import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { LessonRecurrence, PrismaClient, TeacherDutyKind } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { lunchWarningsOf, type LessonRefusalParams } from '../calendar/lesson-judge';
import type { LessonWindow, YearDays } from '../calendar/lesson-weeks';
import { MasterLessonsService } from '../calendar/master-lessons.service';
import { localMinutes } from '../class-teacher/dated-conflicts';
import { judgeTeacherChanges, type TeacherChange, type TeacherObstacle } from '../calendar/teacher-change-judge';
import { breakCoversGroup, breakDaysOf } from '../calendar/publish-days';
import {
  ACADEMIC_YEAR_NOT_FOUND,
  DATE_INVALID,
  TEACHER_HANDOVER_DATE_AFTER_YEAR,
  TEACHER_HANDOVER_LESSON_ON_POST,
  TEACHER_HANDOVER_SAME_TEACHER,
  TEACHER_HANDOVER_SELECTION_UNKNOWN,
  TEACHER_HANDOVER_SUCCESSOR_NOT_TEACHER,
  TEACHER_NOT_FOUND,
} from '../common/problems';
import { todayInZone } from '../common/utils/time';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { readDirectReachFacts, mustAsk } from '../publication/direct-reach';
import { publishModeOf, type PublishMode } from '../publication/publish-mode';
import { localDateOf, schoolTimezone } from '../cover/cover-context';
import { constraintsOfYear } from '../staffing/duty-slot-year';
import { teachesLike } from '../staffing/teaching-staff';
import { readsHr } from '../staffing/hr-visibility';
import { readLoadInput } from '../staffing/load-input';
import { readScopeVersions, withScopeAssessments } from '../staffing/assignment-scope-reader';
import { readCheckPolicy } from '../staffing/staffing-enforcement';
import { scopeModeOf } from '../staffing/staffing-checks';
import { weeklyMinutesOf } from '../common/lesson-lengths';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { HandoverPreviewDto } from './dto/handover-preview.dto';
import { handoverViews } from './handover-history';
import { readHandoverHistory } from './handover-history.read';
import type { HandoverPostView } from '../optimization/interfaces/week-check.interface';
import { fromDateInput, handoverInput, splitYearInput, judgeHandover, loadFigureOf, type HandoverDutyRow, type HandoverFinding, type HandoverShiftRow, type LoadFigure } from './handover-load';
import {
  classifyRow,
  cutOfLesson,
  datedAction,
  datesMeet,
  postRoles,
  shiftChange,
  weekdayOf,
  type DatedAction,
  type PostRole,
  type RowClass,
  handoverPost,
} from './handover-plan';

/*
 * PRÖVA EN ÖVERLÄMNING (V2a): a teacher leaves, a successor takes over from a date. The answer says everything that would change and what stands in the way, and writes nothing: the
 * page shows it without counting anything itself (every figure, state and reason is here, with a code and its params for each sentence).
 *
 * WHAT IS JUDGED IS WHAT A WRITE WILL JUDGE. A lesson's clash with the successor is the clash rule itself (MasterLessonsService.findConflicts), with the successor as its teacher over the
 * weeks from the date; the behörighet, the tjänst and the ordinance's span are staffing-checks.ts's questions, asked once over the whole year (what a change of teacher on the posts is asked
 * today) and once over the year from the date (what the handover should be asked, V2b).
 *
 * NOTHING IS WRITTEN AND NOTHING IS LOCKED. The one row this leaves is the läslogg's: the two teachers' tjänst was read (access-log.ts EMPLOYMENT).
 */

/** A sentence the page says: the code, and the flat values it takes. */
export interface HandoverNote {
  code: HandoverNoteCode;
  params: Record<string, string | number>;
}

export type HandoverNoteCode =
  /** The date is before the läsår: everything goes from its first day. */
  | 'DATE_BEFORE_YEAR'
  /** The date has passed: lessons held since it, with or without attendance, keep the leaving teacher. */
  | 'DATE_IN_PAST'
  /** A post has one teacher without a date: the successor carries the whole year's planned time (beslut A). */
  | 'PLANNED_LOAD_WHOLE_YEAR'
  /** Cut lessons are the school's own on both sides of the date: Generera keeps each part where it stands, with its teacher. */
  | 'CUT_LESSONS_KEPT'
  /** Förlagda lessons are cut too; Generera or "Skriv in det" before the date would write them whole. */
  | 'PLACED_LESSONS'
  | 'BLOCK_LESSONS'
  | 'PARKED_LESSONS'
  /** Lessons where the successor is already on as co-teacher: they become the lead and the co-teacher's place empties. */
  | 'SUCCESSOR_ALREADY_ON'
  /** Calendar rows put on the leaving teacher by hand: they change too. */
  | 'MANUAL_ROWS'
  /** Lessons after the date where the leaving teacher stands in for another: they need a new vikarie. */
  | 'LEAVING_SUBSTITUTES'
  /** The leaving teacher has absences from the date on. */
  | 'LEAVING_ABSENCES'
  /** The school writes drafts: the calendar rows follow at the next publication. */
  | 'DRAFT_ROWS_FOLLOW_PUBLISH'
  /** Direkt, and the school has not answered whether changes may reach families: the answer is asked before the handover. */
  | 'DIRECT_ASK'
  /** Samlästa lessons follow when any of their classes' posts is chosen. */
  | 'SHARED_LESSONS'
  /** A walk between two buildings the successor would have too little time for: told, as the lesson's own edit tells it (the params are TRAVEL_TIME_SHORT's). */
  | 'TRAVEL_TIME_SHORT'
  /** Dated lessons from the date that fall in an absence of the successor's: they go over, and the school needs a vikarie. */
  | 'SUCCESSOR_ABSENT'
  /**
   * A reader without HR-läs was told no on the load or the ordinance's span, judged over the whole year: somebody who may see the employments may get another answer.
   * The date says nothing of the tjänst to such a reader. The choice of posts can still show which term a period lies in, since the load is judged stretch by stretch: that is accepted.
   */
  | 'REFUSED_ON_WHOLE_YEAR'
  /** A class would have no lunch break left on paper once the lesson is the school's own, which Generera keeps: told, not refused (the params are LUNCH_BREAK_TAKEN's). */
  | 'LUNCH_BREAK_TAKEN'
  /** The post {group} {subject} is left as it is: the successor would stand both as co-teacher and with a share, which a post cannot hold. Change the shares first. */
  | 'POST_KEPT_SHARED'
  /** Klasslärarskap that stays: an administrator who teaches cannot be a klasslärare. */
  | 'CLASSES_KEPT'
  /** Every teacher, pupil and guardian concerned gets at most one notice for the whole handover. */
  | 'ONE_NOTICE_PER_PERSON';

export interface HandoverTeacher {
  id: string;
  firstName: string;
  lastName: string;
}

export interface HandoverPost {
  requirementId: string;
  groupName: string;
  subjectName: string;
  lessonsPerWeek: number;
  minutesPerWeek: number;
  /** The leaving teacher's places on the post. */
  roles: PostRole[];
  /** The successor's places on it today. */
  successorRoles: PostRole[];
  /** Förläggningar that follow the post's teacher. */
  placements: number;
  selected: boolean;
  /** ENDED: the post's weeks are over before the date. */
  status: 'GOES' | 'ENDED' | 'ON_POST';
  findings: HandoverFindingOut[];
}

export interface HandoverFindingOut {
  code: string;
  params: Record<string, string | number>;
  mode: 'WARN' | 'REFUSE';
}

export interface HandoverConflict {
  kind: 'LESSON' | 'CHANGEOVER' | 'UNAVAILABLE' | 'SUPERVISION' | 'DUTY' | 'OTHER_SCHOOL' | 'BOARD_DECISION' | 'NOT_QUALIFIED' | 'EXAM';
  /** The other lesson (LESSON, CHANGEOVER), the pass (SUPERVISION) or the successor's own uppdrag (DUTY). */
  label?: string;
  subjectName?: string;
  groupName?: string;
  areaName?: string;
  dayOfWeek?: number;
  startTime?: string;
  endTime?: string;
  /** The weeks and dates of the other lesson or of the pass: two lessons at one hour in odd and even weeks look alike without them. */
  recurrence?: LessonRecurrence;
  startDate?: string | null;
  endDate?: string | null;
  /** NOT_QUALIFIED: the behörighet finding's params, as the sentence STAFF_TEACHER_NOT_QUALIFIED takes them. */
  params?: Record<string, string | number>;
  /** CHANGEOVER: the minutes the school asks between the two. */
  minutes?: number;
}

export interface HandoverLesson {
  lessonId: string;
  groupName: string;
  subjectName: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  recurrence: LessonRecurrence;
  startDate: string | null;
  endDate: string | null;
  /** The lesson belongs to none of the leaving teacher's posts (given by hand, or a post of another teacher's): chosen in `lessonIds`, not through a post. */
  postless: boolean;
  /** The leaving teacher's places on the lesson. */
  roles: ('LEAD' | 'CO_TEACHER')[];
  /** AT_WEEK: cut at `cutFrom` and changed from there; WHOLE: nothing of it lies before the date. Null for one that is over, or parked. */
  cut: 'AT_WEEK' | 'WHOLE' | null;
  cutFrom: string | null;
  isLocked: boolean;
  isPlaced: boolean;
  isParked: boolean;
  /** The block's name when the lesson's post is one of several in a block: it is cut with its card. */
  blockName: string | null;
  successorAlreadyOn: boolean;
  selected: boolean;
  /** ON_POST: a post of the lesson's is left as it is (HandoverPost), so the lesson is too: Generera would lay it back from the post. */
  status: 'GOES' | 'CLASH' | 'ENDED' | 'ON_POST';
  conflicts: HandoverConflict[];
}

export interface HandoverDuty {
  dutyId: string;
  kind: TeacherDutyKind;
  label: string;
  minutesPerWeek: number;
  countsAsTeaching: boolean;
  validFrom: string | null;
  validTo: string | null;
  action: DatedAction;
  selected: boolean;
  conflicts: HandoverConflict[];
}

export interface HandoverShift {
  shiftId: string;
  areaName: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  validFrom: string | null;
  validTo: string | null;
  action: DatedAction;
  /** The first pass that changes hands: the date of the pass's weekday, not the date asked for. Null when none does. */
  changesFrom: string | null;
  selected: boolean;
  conflicts: HandoverConflict[];
}

export interface HandoverClass {
  groupId: string;
  groupName: string;
  successorAlready: boolean;
  selected: boolean;
  /** Why the klasslärarskap would stay with the leaving teacher though chosen. */
  blocked: 'SUCCESSOR_NOT_CLASS_TEACHER' | null;
}

export interface HandoverExam {
  examId: string;
  name: string;
  windowFrom: string;
  windowTo: string;
  successorAlready: boolean;
  selected: boolean;
  /** What stands in the way of the successor's invigilation at the sittings already booked. */
  conflicts: HandoverConflict[];
}

/** The dated lessons from the date: what the handover does to each, counted. Every row is in one group, so all but `passedWithAttendance` add up to the rows from the date. */
export interface HandoverCalendar {
  takenOver: number;
  becomesOrdinary: number;
  otherSubstitute: number;
  passed: number;
  passedWithAttendance: number;
  manual: number;
  leavingSubstitutes: number;
  /** Cancelled rows ahead that change teacher with the rest. */
  cancelled: number;
  /** Rows of the lessons that clash: they stay with the leaving teacher. */
  clashing: number;
  /** Rows of lessons that do go, at a time the successor already has a lesson: they stay with the leaving teacher, since nobody is put on two at once. Listed in `busyRows`. */
  busy: number;
  /** Rows that keep what they have: of a lesson not taken over, before a cut lesson's week, or with no teacher of the two. */
  staying: number;
  busyRows: HandoverBusyRow[];
}

/** A dated lesson the handover leaves because the successor has another then. */
export interface HandoverBusyRow {
  date: string;
  startTime: string;
  endTime: string;
  subjectName: string;
  groupName: string;
  conflicts: HandoverConflict[];
}

/** One teacher's tjänst: as it stands (the whole year), after the handover over the whole year, and after it from the date. */
export interface HandoverFigures {
  before: LoadFigure;
  year: LoadFigure;
  fromDate: LoadFigure;
}

export interface HandoverLoad {
  /** True when the reader may not see how a tjänst changes: a target that would say so is null. */
  periodsHidden: boolean;
  successor: HandoverFigures;
  leaving: HandoverFigures;
  /** What a change of teacher on the posts would be told over the whole year. */
  yearFindings: (HandoverFindingOut & { requirementIds: string[] })[];
  /** The same questions over the year from the date: what the handover is judged by. */
  fromDateFindings: (HandoverFindingOut & { requirementIds: string[] })[];
}

export interface HandoverPreview {
  academicYearId: string;
  /** The date as judged: clamped to the year's first day. */
  fromDate: string;
  /** The school's today. */
  today: string;
  mode: PublishMode;
  fromTeacher: HandoverTeacher;
  toTeacher: HandoverTeacher;
  /** False when a REFUSE finding from the date stands: the handover would be refused. A clashing lesson does not stop it: it is listed, and left as it is. */
  canRun: boolean;
  /** `lessons` are the chosen ones that are not over, clashing ones included; `lessonsGoing` the ones that change teacher. */
  summary: { posts: number; lessons: number; lessonsClashing: number; lessonsGoing: number; duties: number; shifts: number; classes: number; exams: number };
  notes: HandoverNote[];
  posts: HandoverPost[];
  lessons: HandoverLesson[];
  duties: HandoverDuty[];
  shifts: HandoverShift[];
  classes: HandoverClass[];
  exams: HandoverExam[];
  calendar: HandoverCalendar;
  load: HandoverLoad;
}

const twiceOnPost = (post: { coTeacherId: string | null; shares?: ReadonlyArray<{ teacherId: string | null }> }): boolean => post.coTeacherId !== null && (post.shares ?? []).some((share) => share.teacherId === post.coTeacherId);

/** The preview reads a teacher's whole year and asks the clash rule once per lesson; a great tjänst is some hundred statements. */
export const HANDOVER_PREVIEW_TIMEOUT_MS = 60_000;

const asDay = (value: Date): string => value.toISOString().slice(0, 10);
const asDayOrNull = (value: Date | null): string | null => (value === null ? null : asDay(value));
const clock = (value: Date): string => value.toISOString().slice(11, 16);
const minutesOf = (value: Date): number => value.getUTCHours() * 60 + value.getUTCMinutes();
const isDay = (value: string): boolean => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && asDay(parsed) === value;
};

const overlapsClock = (a: { startTime: Date; endTime: Date }, b: { startTime: Date; endTime: Date }): boolean =>
  minutesOf(a.startTime) < minutesOf(b.endTime) && minutesOf(b.startTime) < minutesOf(a.endTime);

/** An instant as the school's clock reads it: the text, and the time of day the weekly rows are held in. */
function wall(instant: Date, timezone: string): { clock: string; time: Date } {
  const minute = localMinutes(instant, timezone);
  const clockText = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  return { clock: clockText, time: new Date(`1970-01-01T${clockText}:00.000Z`) };
}

const findingOut = (finding: HandoverFinding): HandoverFindingOut => ({ code: finding.code, params: finding.params as Record<string, string | number>, mode: finding.mode });

@Injectable()
export class TeacherHandoverService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly masters: MasterLessonsService,
  ) {}

  /**
   * The year's posts that change teacher after today, by name. A year with no handed-over post is answered from the posts' read alone (their names come with it);
   * the history and the school's day are read only for one that has.
   */
  async upcoming(academicYearId: string, user: AuthenticatedUser): Promise<{ posts: HandoverPostView[] }> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const posts = await tx.teachingRequirement.findMany({
        where: { academicYearId, handoverPosts: { some: {} } },
        select: {
          id: true,
          studentGroupId: true,
          subjectId: true,
          teacherId: true,
          coTeacherId: true,
          endDate: true,
          studentGroup: { select: { name: true } },
          subject: { select: { name: true } },
          _count: { select: { handoverPosts: true } },
        },
      });
      if (posts.length === 0) return { posts: [] };
      const history = await readHandoverHistory(tx, posts);
      const today = todayInZone(await schoolTimezone(tx, schoolId)).toISOString().slice(0, 10);
      const groups = new Map(posts.map((post) => [post.studentGroupId, post.studentGroup.name]));
      const subjects = new Map(posts.map((post) => [post.subjectId, post.subject.name]));
      return { posts: handoverViews(history, today, (id) => groups.get(id) ?? '', (id) => subjects.get(id) ?? '') };
    });
  }

  async preview(dto: HandoverPreviewDto, user: AuthenticatedUser): Promise<HandoverPreview> {
    if (dto.fromTeacherId === dto.toTeacherId) {
      throw new BadRequestException({ message: 'Efterträdaren är samma person som den som slutar.', code: TEACHER_HANDOVER_SAME_TEACHER });
    }
    if (!isDay(dto.fromDate)) {
      throw new BadRequestException({ message: `fromDate: ${dto.fromDate} är inget datum.`, code: DATE_INVALID, params: { value: dto.fromDate, kind: 'NO_SUCH_DATE' } });
    }
    return this.prisma.withRls(user, (tx) => this.read(tx, dto, user), { timeoutMs: HANDOVER_PREVIEW_TIMEOUT_MS });
  }

  private async read(tx: PrismaClient, dto: HandoverPreviewDto, user: AuthenticatedUser): Promise<HandoverPreview> {
    const schoolId = requireSchoolId(user);
    const year = await tx.academicYear.findUnique({ where: { id: dto.academicYearId }, select: { id: true, startDate: true, endDate: true } });
    if (!year) throw new NotFoundException({ message: `Academic year ${dto.academicYearId} not found.`, code: ACADEMIC_YEAR_NOT_FOUND });
    const yearStart = asDay(year.startDate);
    const yearEnd = asDay(year.endDate);
    if (dto.fromDate > yearEnd) {
      throw new BadRequestException({ message: `Datumet ligger efter läsårets slut (${yearEnd}).`, code: TEACHER_HANDOVER_DATE_AFTER_YEAR, params: { end: yearEnd } });
    }
    const fromDate = dto.fromDate < yearStart ? yearStart : dto.fromDate;

    const people = await tx.user.findMany({
      where: { id: { in: [dto.fromTeacherId, dto.toTeacherId] } },
      select: { id: true, role: true, teaches: true, isActive: true, deactivatedAt: true, firstName: true, lastName: true },
    });
    const person = (id: string) => {
      const row = people.find((candidate) => candidate.id === id);
      if (!row) throw new NotFoundException({ message: `Teacher ${id} not found.`, code: TEACHER_NOT_FOUND });
      return row;
    };
    const fromTeacher = person(dto.fromTeacherId);
    const toTeacher = person(dto.toTeacherId);
    if (!toTeacher.isActive || !teachesLike(toTeacher)) {
      throw new BadRequestException({ message: 'Efterträdaren ska vara en aktiv lärare.', code: TEACHER_HANDOVER_SUCCESSOR_NOT_TEACHER });
    }

    const loadRead = await readLoadInput(tx, user, dto.academicYearId, schoolId);
    if (!loadRead) throw new NotFoundException({ message: `Academic year ${dto.academicYearId} not found.`, code: ACADEMIC_YEAR_NOT_FOUND });
    const showsPeriods = readsHr(user);
    const policy = await readCheckPolicy(tx, schoolId, showsPeriods);
    const scopeVersions = scopeModeOf(policy) === 'OFF' ? undefined : await readScopeVersions(tx, yearStart);
    const timezone = await schoolTimezone(tx, schoolId);
    const today = asDay(todayInZone(timezone));
    const teachers = [fromTeacher.id, toTeacher.id];
    // The rektor's registered exceptions, as the write reads them: a teacher with one is warned about the span and never refused.
    const input = scopeVersions ? await withScopeAssessments(tx, loadRead.input, scopeVersions, dto.academicYearId) : loadRead.input;

    // ------------------------------------------------------------------ posts
    const mine = input.requirements.filter((row) => postRoles(row, fromTeacher.id).length > 0);
    const chosenPosts = chosen(dto.requirementIds, mine.map((row) => row.id));
    const blocks = await tx.teachingRequirement.findMany({
      where: { academicYearId: dto.academicYearId },
      select: { id: true, studentGroupId: true, subjectId: true, block: { select: { name: true, _count: { select: { requirements: true } } } } },
    });
    const placementRows =
      mine.length === 0
        ? []
        : await tx.teachingRequirementPlacement.findMany({ where: { requirementId: { in: mine.map((row) => row.id) } }, select: { requirementId: true } });
    const posts: HandoverPost[] = mine.map((row) => ({
      requirementId: row.id,
      groupName: row.groupName,
      subjectName: row.subjectName,
      lessonsPerWeek: row.lessonsPerWeek,
      minutesPerWeek: weeklyMinutesOf(row),
      roles: postRoles(row, fromTeacher.id),
      successorRoles: postRoles(row, toTeacher.id),
      placements: placementRows.filter((placement) => placement.requirementId === row.id).length,
      selected: chosenPosts.has(row.id),
      // ON_POST: the successor would be both co-teacher and holder of a share, which the database refuses (REQUIREMENT_SHARES_DO_NOT_FIT TEACHER_ON_POST). The post is left as it is.
      status: row.endDate !== null && row.endDate !== undefined && row.endDate < fromDate ? 'ENDED' : twiceOnPost(handoverPost(row, fromTeacher.id, toTeacher.id)) ? 'ON_POST' : 'GOES',
      findings: [],
    }));
    const movedPosts = new Set(posts.filter((post) => post.selected && post.status === 'GOES').map((post) => post.requirementId));
    const keptOnPost = new Set(mine.filter((row) => posts.some((post) => post.requirementId === row.id && post.selected && post.status === 'ON_POST')).map((row) => `${row.studentGroupId}|${row.subjectId}`));

    // ------------------------------------------------------------------ duties, shifts, classes, exams
    const bothDutyRows = await tx.teacherDuty.findMany({
      where: { academicYearId: dto.academicYearId, userId: { in: teachers } },
      include: { slots: { select: { availabilityConstraint: { select: { dayOfWeek: true, startTime: true, endTime: true } } } } },
      orderBy: [{ label: 'asc' }, { id: 'asc' }],
    });
    const dutyRows = bothDutyRows.filter((row) => row.userId === fromTeacher.id);
    const chosenDuties = chosen(dto.dutyIds, dutyRows.map((row) => row.id));
    const shiftRows = await tx.supervisionShift.findMany({
      where: { academicYearId: dto.academicYearId, userId: { in: teachers } },
      include: { area: { select: { name: true, countsAsTeaching: true } } },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
    });
    const leavingShifts = shiftRows.filter((row) => row.userId === fromTeacher.id);
    const successorShifts = shiftRows.filter((row) => row.userId === toTeacher.id);
    const chosenShifts = chosen(dto.supervisionShiftIds, leavingShifts.map((row) => row.id));
    const appointments = await tx.classTeacherAppointment.findMany({
      where: { academicYearId: dto.academicYearId, userId: { in: teachers } },
      select: { userId: true, studentGroupId: true },
    });
    const classNames = new Map(
      (appointments.length === 0
        ? []
        : await tx.studentGroup.findMany({ where: { id: { in: appointments.map((row) => row.studentGroupId) } }, select: { id: true, name: true } })
      ).map((group) => [group.id, group.name]),
    );
    const leavingClasses = appointments.filter((row) => row.userId === fromTeacher.id);
    const chosenClasses = chosen(dto.classGroupIds, leavingClasses.map((row) => row.studentGroupId));
    const invigilations = await tx.examInvigilator.findMany({
      where: { teacherId: { in: teachers }, sitting: { exam: { academicYearId: dto.academicYearId, windowTo: { gte: new Date(`${fromDate}T00:00:00.000Z`) } } } },
      select: { teacherId: true, examId: true, sitting: { select: { bookingId: true, exam: { select: { name: true, windowFrom: true, windowTo: true } } } } },
    });
    const leavingExams = [...new Map(invigilations.filter((row) => row.teacherId === fromTeacher.id).map((row) => [row.examId, row.sitting.exam])).entries()];
    const successorExams = new Set(invigilations.filter((row) => row.teacherId === toTeacher.id).map((row) => row.examId));
    const chosenExams = chosen(dto.examIds, leavingExams.map(([id]) => id));

    // ------------------------------------------------------------------ lessons
    const bothLessons = await tx.masterLesson.findMany({
      where: { academicYearId: dto.academicYearId, OR: [{ teacherId: { in: teachers } }, { coTeacherId: { in: teachers } }] },
      select: {
        id: true,
        teacherId: true,
        coTeacherId: true,
        studentGroupId: true,
        subjectId: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
        recurrence: true,
        startDate: true,
        endDate: true,
        isLocked: true,
        isParked: true,
        fromPlacement: true,
        isGenerated: true,
        roomId: true,
        subject: { select: { name: true } },
        studentGroup: { select: { name: true, gradeLevel: true } },
        extraGroups: { select: { studentGroupId: true } },
        participants: { select: { studentId: true } },
      },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
    });
    const breaks = await tx.schoolBreak.findMany({
      where: { academicYearId: dto.academicYearId, startDate: { lte: year.endDate }, endDate: { gte: year.startDate } },
      select: { startDate: true, endDate: true, minGradeLevel: true, maxGradeLevel: true },
    });
    const yearDaysByGrade = new Map<number | null, YearDays>();
    const yearDaysOf = (grade: number | null): YearDays => {
      let days = yearDaysByGrade.get(grade);
      if (!days) {
        const covering = breaks.filter((entry) => breakCoversGroup(entry, grade));
        days = { startDate: yearStart, endDate: yearEnd, closed: new Set(breakDaysOf(covering, yearStart, yearEnd).keys()) };
        yearDaysByGrade.set(grade, days);
      }
      return days;
    };
    const leavingLessons = bothLessons.filter((lesson) => lesson.teacherId === fromTeacher.id || lesson.coTeacherId === fromTeacher.id);
    const successorLessons = bothLessons.filter((lesson) => !lesson.isParked && (lesson.teacherId === toTeacher.id || lesson.coTeacherId === toTeacher.id));

    // A lesson of a post of the teacher's goes with the post. One that belongs to none of them is chosen in `lessonIds`; without that list it goes when every post does (the whole tjänst). So two
    // handovers after each other take everything, also for a page that always sends its lists.
    const everything = dto.requirementIds === undefined || (mine.length > 0 && mine.every((row) => chosenPosts.has(row.id)));
    const selectedPostKeys = new Set(mine.filter((row) => chosenPosts.has(row.id)).map((row) => `${row.studentGroupId}|${row.subjectId}`));
    const postKeys = new Set(mine.map((row) => `${row.studentGroupId}|${row.subjectId}`));
    const keysOf = (lesson: (typeof leavingLessons)[number]): string[] => [lesson.studentGroupId, ...lesson.extraGroups.map((group) => group.studentGroupId)].map((group) => `${group}|${lesson.subjectId}`);
    const postlessIds = leavingLessons.filter((lesson) => keysOf(lesson).every((key) => !postKeys.has(key))).map((lesson) => lesson.id);
    if (dto.lessonIds?.some((id) => !postlessIds.includes(id) && leavingLessons.some((lesson) => lesson.id === id))) {
      throw new BadRequestException({ message: 'Lektionen hör till en post och väljs genom den.', code: TEACHER_HANDOVER_LESSON_ON_POST });
    }
    const chosenLessons = chosen(dto.lessonIds, postlessIds);
    const lessons: HandoverLesson[] = [];
    const moving: { lesson: (typeof leavingLessons)[number]; entry: HandoverLesson }[] = [];
    for (const lesson of leavingLessons) {
      const keys = keysOf(lesson);
      const postless = keys.every((key) => !postKeys.has(key));
      const selected = postless ? (dto.lessonIds === undefined ? everything : chosenLessons.has(lesson.id)) : keys.some((key) => selectedPostKeys.has(key));
      const window: LessonWindow = { recurrence: lesson.recurrence as LessonRecurrence, startDate: asDayOrNull(lesson.startDate), endDate: asDayOrNull(lesson.endDate) };
      const roles: HandoverLesson['roles'] = [
        ...(lesson.teacherId === fromTeacher.id ? (['LEAD'] as const) : []),
        ...(lesson.coTeacherId === fromTeacher.id ? (['CO_TEACHER'] as const) : []),
      ];
      // A parked lesson occupies nothing and has no weeks on the board: it changes whole.
      const cut = lesson.isParked ? null : cutOfLesson(window, yearDaysOf(lesson.studentGroup.gradeLevel), fromDate, lesson.dayOfWeek);
      const block = blocks.find((post) => post.studentGroupId === lesson.studentGroupId && post.subjectId === lesson.subjectId)?.block;
      const entry: HandoverLesson = {
        lessonId: lesson.id,
        groupName: lesson.studentGroup.name,
        subjectName: lesson.subject.name,
        dayOfWeek: lesson.dayOfWeek,
        startTime: clock(lesson.startTime),
        endTime: clock(lesson.endTime),
        recurrence: lesson.recurrence as LessonRecurrence,
        startDate: asDayOrNull(lesson.startDate),
        endDate: asDayOrNull(lesson.endDate),
        postless,
        roles,
        cut: cut === null || cut.kind === 'ENDED' ? null : cut.kind === 'CUT' ? 'AT_WEEK' : 'WHOLE',
        cutFrom: cut?.kind === 'CUT' ? cut.cutFrom : null,
        isLocked: lesson.isLocked,
        isPlaced: lesson.fromPlacement,
        isParked: lesson.isParked,
        blockName: block && block._count.requirements > 1 ? block.name : null,
        successorAlreadyOn: lesson.teacherId === toTeacher.id || lesson.coTeacherId === toTeacher.id,
        selected,
        status: cut?.kind === 'ENDED' ? 'ENDED' : selected && keys.some((key) => keptOnPost.has(key)) ? 'ON_POST' : 'GOES',
        conflicts: [],
      };
      lessons.push(entry);
      if (selected && entry.status === 'GOES') moving.push({ lesson, entry });
    }

    // ------------------------------------------------------------------ what stands in the way: the teacher's questions, the same the write asks (teacher-change-judge.ts)
    const basis = await rostersOfYear(tx, user, dto.academicYearId);
    const changes = moving.map(({ lesson, entry }): TeacherChange => ({
      lesson,
      ...teachersAfter(lesson, fromTeacher.id, toTeacher.id),
      from: entry.cutFrom === null ? null : new Date(`${entry.cutFrom}T00:00:00.000Z`),
      ...(lesson.isParked ? { parked: true } : {}),
      // What the write takes over is the school's from then on, so a lesson Generera laid and nobody has taken over becomes one Generera keeps: a lock to the lunch rule.
      ...(lesson.isGenerated && !lesson.isLocked && !lesson.fromPlacement && lesson.extraGroups.length === 0 && lesson.participants.length === 0 ? { locks: true } : {}),
    }));
    const verdicts = await judgeTeacherChanges(tx, this.masters, { academicYearId: dto.academicYearId, schoolId, basis, year: { startDate: yearStart, endDate: yearEnd } }, changes);
    verdicts.forEach((verdict, index) => {
      const { entry } = moving[index]!;
      entry.conflicts = verdict.obstacles.map(conflictOf);
      if (!verdict.ok) entry.status = 'CLASH';
    });
    const lunchWarnings = lunchWarningsOf(verdicts.flatMap((verdict) => (verdict.ok && verdict.lunchTaken ? [{ lunchTaken: verdict.lunchTaken as LessonRefusalParams }] : [])));
    // The successor's own passes, which a duty or a pass taken over is held against.
    const shiftsOfSuccessor = (dayOfWeek: number, times: { startTime: Date; endTime: Date }, from: string | null, to: string | null): HandoverConflict[] =>
      successorShifts
        .filter(
          (shift) =>
            shift.dayOfWeek === dayOfWeek &&
            overlapsClock(shift, times) &&
            datesMeet({ from, to }, { from: asDayOrNull(shift.validFrom), to: asDayOrNull(shift.validTo) }),
        )
        .map(shiftHit);

    // ------------------------------------------------------------------ duties and passes that go along, against the successor's week
    const lessonsOfSuccessor = (dayOfWeek: number, times: { startTime: Date; endTime: Date }, from: string, to: string | null): HandoverConflict[] =>
      successorLessons
        .filter(
          (lesson) =>
            lesson.dayOfWeek === dayOfWeek &&
            overlapsClock(lesson, times) &&
            datesMeet({ from, to }, { from: asDayOrNull(lesson.startDate), to: asDayOrNull(lesson.endDate) }),
        )
        .map((lesson) => ({
          kind: 'LESSON' as const,
          subjectName: lesson.subject.name,
          groupName: lesson.studentGroup.name,
          dayOfWeek: lesson.dayOfWeek,
          startTime: clock(lesson.startTime),
          endTime: clock(lesson.endTime),
        }));
    const successorDuties = bothDutyRows.filter((row) => row.userId === toTeacher.id);
    // The successor's own weekly unavailability, the uppdrag's own times aside (said as DUTY above): the clash rule asks it of a lesson, and nothing asks it of an uppdrag or a pass.
    const successorBlocked =
      dutyRows.length === 0 && leavingShifts.length === 0 && leavingExams.length === 0
        ? []
        : await tx.availabilityConstraint.findMany({
            where: { resourceType: 'TEACHER', userId: toTeacher.id, type: 'UNAVAILABLE', date: null, dayOfWeek: { not: null }, teacherDutySlot: { is: null }, AND: [constraintsOfYear(dto.academicYearId)] },
            select: { dayOfWeek: true, startTime: true, endTime: true },
            orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
          });
    const unavailableOfSuccessor = (dayOfWeek: number, times: { startTime: Date; endTime: Date }): HandoverConflict[] =>
      successorBlocked
        .filter((row) => row.dayOfWeek === dayOfWeek && overlapsClock(row, times))
        .map((row) => ({ kind: 'UNAVAILABLE' as const, dayOfWeek, startTime: clock(row.startTime), endTime: clock(row.endTime) }));
    const duties: HandoverDuty[] = dutyRows.map((duty) => {
      const action = datedAction(asDayOrNull(duty.validFrom), asDayOrNull(duty.validTo), fromDate, yearStart);
      const selected = chosenDuties.has(duty.id);
      const moves = selected && action !== 'ENDED';
      const from = action === 'MOVE' && duty.validFrom !== null ? asDay(duty.validFrom) : fromDate;
      return {
        dutyId: duty.id,
        kind: duty.kind,
        label: duty.label,
        minutesPerWeek: duty.minutesPerWeek,
        countsAsTeaching: duty.countsAsTeaching,
        validFrom: asDayOrNull(duty.validFrom),
        validTo: asDayOrNull(duty.validTo),
        action,
        selected,
        // The uppdrag's own times against the successor's week: lessons, passes and the times of their own uppdrag.
        conflicts: moves
          ? duty.slots.flatMap(({ availabilityConstraint: at }) => {
              const weekday = at.dayOfWeek ?? 0;
              const window = { from, to: asDayOrNull(duty.validTo) };
              return [
                ...lessonsOfSuccessor(weekday, at, window.from, window.to),
                ...shiftsOfSuccessor(weekday, at, window.from, window.to),
                ...unavailableOfSuccessor(weekday, at),
                ...successorDuties
                  .filter((other) => datesMeet(window, { from: asDayOrNull(other.validFrom), to: asDayOrNull(other.validTo) }))
                  .flatMap((other) =>
                    other.slots
                      .filter((slot) => slot.availabilityConstraint.dayOfWeek === weekday && overlapsClock(slot.availabilityConstraint, at))
                      .map(({ availabilityConstraint: held }): HandoverConflict => ({ kind: 'DUTY', label: other.label, dayOfWeek: weekday, startTime: clock(held.startTime), endTime: clock(held.endTime) })),
                  ),
              ];
            })
          : [],
      };
    });
    // A pass with a decision of the vikarietavla ahead is not handed on (supervision.service.ts refuseCoversLeftBehind, 409 SUPERVISION_SHIFT_HAS_COVERS): it must be undone on the board first.
    const decisions =
      leavingShifts.length === 0
        ? []
        : await tx.supervisionCover.findMany({ where: { shiftId: { in: leavingShifts.map((row) => row.id) }, endsAt: { gt: new Date() } }, select: { shiftId: true, date: true }, orderBy: [{ date: 'asc' }] });
    const shifts: HandoverShift[] = leavingShifts.map((shift) => {
      const { action, changesFrom } = shiftChange(asDayOrNull(shift.validFrom), asDayOrNull(shift.validTo), fromDate, { startDate: yearStart, endDate: yearEnd }, shift.dayOfWeek);
      const selected = chosenShifts.has(shift.id);
      const from = changesFrom ?? fromDate;
      const to = asDayOrNull(shift.validTo);
      return {
        shiftId: shift.id,
        areaName: shift.area.name,
        dayOfWeek: shift.dayOfWeek,
        startTime: clock(shift.startTime),
        endTime: clock(shift.endTime),
        validFrom: asDayOrNull(shift.validFrom),
        validTo: to,
        action,
        changesFrom,
        selected,
        conflicts:
          selected && action !== 'ENDED'
            ? [
                ...lessonsOfSuccessor(shift.dayOfWeek, shift, from, to),
                ...shiftsOfSuccessor(shift.dayOfWeek, shift, from, to),
                ...unavailableOfSuccessor(shift.dayOfWeek, shift),
                // Every decision from the first pass that changes hands stands in the way.
                ...decisions
                  .filter((row) => row.shiftId === shift.id && asDay(row.date) >= from)
                  .slice(0, 1)
                  .map((row): HandoverConflict => ({ kind: 'BOARD_DECISION', label: asDay(row.date), dayOfWeek: shift.dayOfWeek, startTime: clock(shift.startTime), endTime: clock(shift.endTime) })),
              ]
            : [],
      };
    });
    const classes: HandoverClass[] = leavingClasses.map((row) => ({
      groupId: row.studentGroupId,
      groupName: classNames.get(row.studentGroupId) ?? '',
      successorAlready: appointments.some((other) => other.userId === toTeacher.id && other.studentGroupId === row.studentGroupId),
      selected: chosenClasses.has(row.studentGroupId),
      // A klasslärare is a TEACHER (Administratör som lärare, beslut 4): a teaching administrator takes the lessons over and not the class.
      blocked: toTeacher.role === 'TEACHER' ? null : ('SUCCESSOR_NOT_CLASS_TEACHER' as const),
    }));
    const examConflicts = await examConflictsOf(tx, { invigilations, fromId: fromTeacher.id, toId: toTeacher.id, fromDate, timezone, unavailable: unavailableOfSuccessor });
    const exams: HandoverExam[] = leavingExams.map(([examId, exam]) => ({
      examId,
      name: exam.name,
      windowFrom: asDay(exam.windowFrom),
      windowTo: asDay(exam.windowTo),
      successorAlready: successorExams.has(examId),
      selected: chosenExams.has(examId),
      conflicts: chosenExams.has(examId) && !successorExams.has(examId) ? (examConflicts.get(examId) ?? []) : [],
    }));

    // ------------------------------------------------------------------ calendar
    // Every dated row from the date that concerns the two: the leaving teacher's lessons, and whatever they stand on. Each row is in one group, so the groups add up to the rows. Only what
    // really goes moves: a lesson that clashes keeps its rows, and a lesson cut at a week keeps the ones before that week.
    const going = moving.filter(({ entry }) => entry.status === 'GOES');
    const movingIds = new Set(going.map(({ lesson }) => lesson.id));
    const cutFromOf = new Map(going.map(({ lesson, entry }) => [lesson.id, entry.cutFrom]));
    const clashingIds = new Set(moving.filter(({ entry }) => entry.status === 'CLASH').map(({ lesson }) => lesson.id));
    const leavingIds = new Set(leavingLessons.map((lesson) => lesson.id));
    const datesAhead = { gte: new Date(`${fromDate}T00:00:00.000Z`), lte: year.endDate };
    const datedRows = await tx.calendarLesson.findMany({
      where: {
        date: datesAhead,
        OR: [{ masterLessonId: { in: [...leavingIds] } }, { teachers: { some: { teacherId: fromTeacher.id } } }],
      },
      select: {
        id: true,
        date: true,
        startsAt: true,
        endsAt: true,
        status: true,
        masterLessonId: true,
        subjectId: true,
        studentGroupId: true,
        teachers: { select: { teacherId: true, role: true } },
        _count: { select: { attendanceRecords: true } },
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    const counts: Record<RowClass, number> = { TAKEN_OVER: 0, BECOMES_ORDINARY: 0, OTHER_SUBSTITUTE: 0, PASSED: 0, MANUAL: 0, LEAVING_SUBSTITUTES: 0, CANCELLED: 0, UNTOUCHED: 0 };
    let passedWithAttendance = 0;
    let clashing = 0;
    const now = new Date();
    const classified: { row: (typeof datedRows)[number]; kind: RowClass }[] = [];
    for (const row of datedRows) {
      if (row.masterLessonId !== null && clashingIds.has(row.masterLessonId)) {
        clashing += 1;
        continue;
      }
      const cutFrom = row.masterLessonId === null ? undefined : cutFromOf.get(row.masterLessonId);
      // A lesson of the teacher's that is not taken over (not chosen, or over), and the part of a cut one that lies before its week, keep what they have.
      const keeps = (row.masterLessonId !== null && leavingIds.has(row.masterLessonId) && !movingIds.has(row.masterLessonId)) || (cutFrom != null && asDay(row.date) < cutFrom);
      const hasAttendance = row._count.attendanceRecords > 0;
      const kind = keeps
        ? null
        : classifyRow(
            { startsAt: row.startsAt, masterLessonId: row.masterLessonId, hasAttendance, cancelled: row.status === 'CANCELLED', teachers: row.teachers },
            { fromId: fromTeacher.id, toId: toTeacher.id, now, lessonsMoved: movingIds, everything },
          );
      classified.push({ row, kind: kind ?? 'UNTOUCHED' });
      if (kind === 'PASSED' && hasAttendance) passedWithAttendance += 1;
    }

    // A row that would put the successor on a lesson they are not on, and one they are to hold: only then is their own calendar asked.
    const joins = ({ row, kind }: (typeof classified)[number]): boolean =>
      (kind === 'TAKEN_OVER' || kind === 'MANUAL' || (kind === 'OTHER_SUBSTITUTE' && row.teachers.some((teacher) => teacher.teacherId === fromTeacher.id))) &&
      !row.teachers.some((teacher) => teacher.teacherId === toTeacher.id);
    const holds = ({ kind }: (typeof classified)[number]): boolean => kind === 'TAKEN_OVER' || kind === 'MANUAL' || kind === 'BECOMES_ORDINARY';
    const asked = classified.some((entry) => joins(entry) || holds(entry));
    // What the successor already has, by date: the rows the vikarie rule asks of a substitute (CalendarLessonsService.teacherHasClash), and each row that goes over joins them.
    type Booked = { id: string; date: Date; startsAt: Date; endsAt: Date; subjectId: string; studentGroupId: string };
    const booked = new Map<string, Booked[]>();
    const book = (row: Booked): void => {
      const list = booked.get(asDay(row.date));
      if (list) list.push(row);
      else booked.set(asDay(row.date), [row]);
    };
    const theirRows = asked
      ? await tx.calendarLesson.findMany({
          where: { date: datesAhead, status: { in: ['SCHEDULED', 'COMPLETED'] }, teachers: { some: { teacherId: toTeacher.id } } },
          select: { id: true, date: true, startsAt: true, endsAt: true, subjectId: true, studentGroupId: true },
          orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        })
      : [];
    for (const row of theirRows) book(row);
    const successorAbsences = asked
      ? await tx.teacherAbsence.findMany({ where: { userId: toTeacher.id, status: 'ACTIVE', endsAt: { gt: datesAhead.gte } }, select: { startsAt: true, endsAt: true } })
      : [];
    const left: { row: Booked; other: Booked }[] = [];
    let absentRows = 0;
    let firstAbsent: string | null = null;
    for (const entry of classified) {
      const { row, kind } = entry;
      if (joins(entry)) {
        const other = booked.get(asDay(row.date))?.find((held) => held.id !== row.id && held.startsAt < row.endsAt && row.startsAt < held.endsAt);
        if (other) {
          left.push({ row, other });
          continue;
        }
        book(row);
      }
      // Their own absence takes nothing from the handover: the lesson is theirs, and the school needs a vikarie for it.
      if (holds(entry) && successorAbsences.some((absence) => absence.startsAt < row.endsAt && row.startsAt < absence.endsAt)) {
        absentRows += 1;
        firstAbsent ??= asDay(row.date);
      }
      counts[kind] += 1;
    }
    const named = left.flatMap(({ row, other }) => [row, other]);
    const [subjectsNamed, groupsNamed] = named.length
      ? await Promise.all([
          tx.subject.findMany({ where: { id: { in: [...new Set(named.map((row) => row.subjectId))] } }, select: { id: true, name: true } }),
          tx.studentGroup.findMany({ where: { id: { in: [...new Set(named.map((row) => row.studentGroupId))] } }, select: { id: true, name: true } }),
        ])
      : [[], []];
    const subjectName = new Map(subjectsNamed.map((row) => [row.id, row.name]));
    const groupName = new Map(groupsNamed.map((row) => [row.id, row.name]));
    const timesOf = (row: Booked) => ({
      subjectName: subjectName.get(row.subjectId) ?? '',
      groupName: groupName.get(row.studentGroupId) ?? '',
      startTime: wall(row.startsAt, timezone).clock,
      endTime: wall(row.endsAt, timezone).clock,
    });
    const busyRows: HandoverBusyRow[] = left.map(({ row, other }) => ({ date: asDay(row.date), ...timesOf(row), conflicts: [{ kind: 'LESSON', startDate: asDay(row.date), ...timesOf(other) }] }));
    const calendar: HandoverCalendar = {
      takenOver: counts.TAKEN_OVER,
      becomesOrdinary: counts.BECOMES_ORDINARY,
      otherSubstitute: counts.OTHER_SUBSTITUTE,
      passed: counts.PASSED,
      passedWithAttendance,
      manual: counts.MANUAL,
      leavingSubstitutes: counts.LEAVING_SUBSTITUTES,
      cancelled: counts.CANCELLED,
      clashing,
      busy: busyRows.length,
      staying: counts.UNTOUCHED,
      busyRows,
    };

    // ------------------------------------------------------------------ load: the whole year, and the year from the date
    const loadArgs = {
      input,
      fromId: fromTeacher.id,
      toId: toTeacher.id,
      requirementIds: movedPosts,
      duties: bothDutyRows.map((duty): HandoverDutyRow => ({
        id: duty.id,
        userId: duty.userId,
        kind: duty.kind,
        minutesPerWeek: duty.minutesPerWeek,
        countsAsTeaching: duty.countsAsTeaching,
        validFrom: asDayOrNull(duty.validFrom),
        validTo: asDayOrNull(duty.validTo),
      })),
      dutyIds: chosenDuties,
      shifts: shiftRows.map((shift): HandoverShiftRow => ({
        id: shift.id,
        userId: shift.userId,
        start: minutesOf(shift.startTime),
        end: minutesOf(shift.endTime),
        validFrom: asDayOrNull(shift.validFrom),
        validTo: asDayOrNull(shift.validTo),
        countsAsTeaching: shift.area.countsAsTeaching,
      })),
      shiftIds: chosenShifts,
      inactiveFrom: new Map(
        people.filter((row) => !row.isActive && row.deactivatedAt !== null).map((row) => [row.id, asDay(todayInZone(timezone, row.deactivatedAt!))]),
      ),
      fromDate,
    };
    // Without HR-läs the load is the year's as a handover on its first day would leave it: the chosen posts, uppdrag and passes that change hands, whole on the successor. A figure that moved
    // with the date would move a verdict where one of the tjänst's periods ends, and say when that is. What is over before the date changes hands to nobody and is not counted: its end is a
    // date the reader sees, so leaving it out says nothing a choice by id would not. movedPosts has no post that is over. An uppdrag and a pass are judged by their end date alone: a pass
    // with no weekday left before the year ends is still counted, as that would otherwise move the figure in the year's last week.
    const stillOn = (end: string | null | undefined): boolean => !end || end >= fromDate;
    const after = handoverInput(
      showsPeriods
        ? loadArgs
        : {
            ...loadArgs,
            dutyIds: new Set(loadArgs.duties.filter((duty) => chosenDuties.has(duty.id) && stillOn(duty.validTo)).map((duty) => duty.id)),
            shiftIds: new Set(loadArgs.shifts.filter((shift) => chosenShifts.has(shift.id) && stillOn(shift.validTo)).map((shift) => shift.id)),
            fromDate: yearStart,
          },
    );
    const figuresOf = (userId: string): HandoverFigures => ({
      before: loadFigureOf(input, userId, showsPeriods),
      year: loadFigureOf(after, userId, showsPeriods),
      // Without HR-läs the figure from the date is the year's: its verdict would otherwise change where a period ends.
      fromDate: showsPeriods ? loadFigureOf(fromDateInput(after, fromDate), userId, showsPeriods) : loadFigureOf(after, userId, showsPeriods),
    });
    const scoped = { toId: toTeacher.id, requirementIds: movedPosts, policy, ...(scopeVersions ? { scopeVersions } : {}) };
    const notQualified = (finding: { code: string }): boolean => finding.code.startsWith('STAFF_TEACHER_NOT_QUALIFIED');
    const yearFindings = judgeHandover({ before: input, after, ...scoped });
    const judged = judgeHandover({
      before: fromDateInput(input, fromDate),
      after: fromDateInput(after, fromDate),
      ...scoped,
      scopeYear: { before: input, after: splitYearInput(input, after, movedPosts, fromDate) },
    });
    // A reader who may not see the post's percentages gets load and span from the whole year: where a verdict appears as the date moves says the percentage (and when a period ends).
    const fromDateFindings = showsPeriods ? judged : [...judged.filter(notQualified), ...yearFindings.filter((finding) => !notQualified(finding))];
    const load: HandoverLoad = {
      periodsHidden: !showsPeriods,
      successor: figuresOf(toTeacher.id),
      leaving: figuresOf(fromTeacher.id),
      yearFindings: yearFindings.map((finding) => ({ ...findingOut(finding), requirementIds: finding.requirementIds })),
      fromDateFindings: fromDateFindings.map((finding) => ({ ...findingOut(finding), requirementIds: finding.requirementIds })),
    };
    // A behörighet finding is the post's own: said on the post as well, from the date.
    for (const post of posts) {
      post.findings = fromDateFindings
        .filter((finding) => finding.requirementIds.length === 1 && finding.requirementIds[0] === post.requirementId && finding.code.startsWith('STAFF_TEACHER_NOT_QUALIFIED'))
        .map(findingOut);
    }

    // ------------------------------------------------------------------ what the school should know
    const absences = await tx.teacherAbsence.count({ where: { userId: fromTeacher.id, status: 'ACTIVE', endsAt: { gte: new Date(`${fromDate}T00:00:00.000Z`) } } });
    // The walks the successor would have too little time for, over the lessons that go, as they will stand.
    const walks = await this.masters.walksAfterTeacherChange(
      tx,
      basis,
      schoolId,
      toTeacher.id,
      going.map(({ lesson, entry }) => ({
        id: lesson.id,
        academicYearId: dto.academicYearId,
        dayOfWeek: lesson.dayOfWeek,
        roomId: lesson.roomId,
        isParked: lesson.isParked,
        ...teachersAfter(lesson, fromTeacher.id, toTeacher.id),
        startDate: entry.cutFrom === null ? lesson.startDate : new Date(`${entry.cutFrom}T00:00:00.000Z`),
      })),
    );
    const mode = await publishModeOf(tx, schoolId);
    const facts = await readDirectReachFacts(tx, dto.academicYearId);
    const notes: HandoverNote[] = [];
    const note = (code: HandoverNoteCode, params: Record<string, string | number> = {}) => notes.push({ code, params });
    const goingLessons = lessons.filter((lesson) => lesson.selected && (lesson.status === 'GOES' || lesson.status === 'CLASH'));
    const countOf = (test: (lesson: HandoverLesson) => boolean): number => goingLessons.filter(test).length;
    if (dto.fromDate < yearStart) note('DATE_BEFORE_YEAR', { start: yearStart });
    if (fromDate < today) note('DATE_IN_PAST', { today });
    if (movedPosts.size > 0) note('PLANNED_LOAD_WHOLE_YEAR', { posts: movedPosts.size });
    const cutLessons = countOf((lesson) => lesson.cut === 'AT_WEEK');
    if (cutLessons > 0) note('CUT_LESSONS_KEPT', { count: cutLessons });
    const placed = countOf((lesson) => lesson.isPlaced);
    if (placed > 0) note('PLACED_LESSONS', { count: placed });
    const inBlock = countOf((lesson) => lesson.blockName !== null);
    if (inBlock > 0) note('BLOCK_LESSONS', { count: inBlock });
    const parked = countOf((lesson) => lesson.isParked);
    if (parked > 0) note('PARKED_LESSONS', { count: parked });
    const already = countOf((lesson) => lesson.successorAlreadyOn);
    if (already > 0) note('SUCCESSOR_ALREADY_ON', { count: already });
    const shared = moving.filter(({ lesson }) => lesson.extraGroups.length > 0).length;
    if (shared > 0) note('SHARED_LESSONS', { count: shared });
    for (const warning of lunchWarnings) note('LUNCH_BREAK_TAKEN', warning.params);
    for (const walk of walks) note('TRAVEL_TIME_SHORT', walk.params);
    for (const post of posts) if (post.selected && post.status === 'ON_POST') note('POST_KEPT_SHARED', { group: post.groupName, subject: post.subjectName });
    const keptClasses = classes.filter((row) => row.selected && row.blocked !== null).length;
    if (keptClasses > 0) note('CLASSES_KEPT', { count: keptClasses });
    if (calendar.manual > 0) note('MANUAL_ROWS', { count: calendar.manual });
    if (calendar.leavingSubstitutes > 0) note('LEAVING_SUBSTITUTES', { count: calendar.leavingSubstitutes });
    if (absences > 0) note('LEAVING_ABSENCES', { count: absences });
    if (firstAbsent !== null) note('SUCCESSOR_ABSENT', { count: absentRows, first: firstAbsent });
    if (!showsPeriods && fromDateFindings.some((finding) => finding.mode === 'REFUSE' && !notQualified(finding))) note('REFUSED_ON_WHOLE_YEAR');
    if (mode === 'DRAFT') note('DRAFT_ROWS_FOLLOW_PUBLISH');
    if (facts !== null && mustAsk(mode, facts) && calendar.takenOver + calendar.becomesOrdinary + calendar.manual > 0) {
      note('DIRECT_ASK', { validFrom: facts.validFrom, validTo: facts.validTo });
    }
    note('ONE_NOTICE_PER_PERSON');

    // The tjänst of the two was read (anställning): the läslogg says so, as the tjänstefördelning's does.
    const read = input.employments.filter((row) => teachers.includes(row.userId)).map((row) => row.userId);
    if (read.length > 0) await recordRead(tx, 'EMPLOYMENT', read, user.channel);
    // How many absences the leaving teacher has ahead is a fact about their absences: the läsloggen says who read it.
    if (absences > 0) await recordRead(tx, 'STAFF_ABSENCES', [fromTeacher.id], user.channel);
    if (firstAbsent !== null) await recordRead(tx, 'STAFF_ABSENCES', [toTeacher.id], user.channel);

    return {
      academicYearId: dto.academicYearId,
      fromDate,
      today,
      mode,
      fromTeacher: { id: fromTeacher.id, firstName: fromTeacher.firstName, lastName: fromTeacher.lastName },
      toTeacher: { id: toTeacher.id, firstName: toTeacher.firstName, lastName: toTeacher.lastName },
      canRun: fromDateFindings.every((finding) => finding.mode !== 'REFUSE'),
      summary: {
        posts: movedPosts.size,
        lessons: goingLessons.length,
        lessonsClashing: countOf((lesson) => lesson.status === 'CLASH'),
        lessonsGoing: countOf((lesson) => lesson.status === 'GOES'),
        duties: duties.filter((duty) => duty.selected && duty.action !== 'ENDED').length,
        shifts: shifts.filter((shift) => shift.selected && shift.action !== 'ENDED').length,
        classes: classes.filter((row) => row.selected && row.blocked === null).length,
        exams: exams.filter((row) => row.selected).length,
      },
      notes,
      posts,
      lessons,
      duties,
      shifts,
      classes,
      exams,
      calendar,
      load,
    };
  }
}

/** The ids a choice names: all of `own` when the choice is absent; an id that is not the leaving teacher's refuses the request. */
function chosen(ids: readonly string[] | undefined, own: readonly string[]): Set<string> {
  if (ids === undefined) return new Set(own);
  const known = new Set(own);
  if (ids.some((id) => !known.has(id))) {
    throw new BadRequestException({ message: 'Valet nämner något som inte är den lärarens.', code: TEACHER_HANDOVER_SELECTION_UNKNOWN });
  }
  return new Set(ids);
}

interface Invigilation {
  teacherId: string;
  examId: string;
  sitting: { bookingId: string | null; exam: { name: string } };
}

/**
 * What stands in the way of the successor's tentamensvakt at the sittings already booked, by exam: their own other vakt, their own dated lesson, their weekly unavailability, at the booked
 * time. A sitting with no booking has no time yet, and the planner asks everything when it books.
 */
async function examConflictsOf(
  tx: PrismaClient,
  args: {
    invigilations: readonly Invigilation[];
    fromId: string;
    toId: string;
    fromDate: string;
    timezone: string;
    unavailable: (dayOfWeek: number, times: { startTime: Date; endTime: Date }) => HandoverConflict[];
  },
): Promise<Map<string, HandoverConflict[]>> {
  const out = new Map<string, HandoverConflict[]>();
  const bookingIds = args.invigilations.flatMap((row) => (row.sitting.bookingId ? [row.sitting.bookingId] : []));
  if (bookingIds.length === 0) return out;
  const bookings = await tx.roomBooking.findMany({ where: { id: { in: [...new Set(bookingIds)] } }, select: { id: true, startsAt: true, endsAt: true } });
  const timeOf = new Map(bookings.map((booking) => [booking.id, booking]));
  const leaving = args.invigilations.filter((row) => row.teacherId === args.fromId && row.sitting.bookingId !== null && timeOf.has(row.sitting.bookingId));
  const ahead = leaving.filter((row) => localDateOf(timeOf.get(row.sitting.bookingId!)!.startsAt, args.timezone) >= args.fromDate);
  if (ahead.length === 0) return out;
  const theirs = args.invigilations.filter((row) => row.teacherId === args.toId && row.sitting.bookingId !== null && timeOf.has(row.sitting.bookingId));
  const spans = ahead.map((row) => timeOf.get(row.sitting.bookingId!)!);
  const lessons = await tx.calendarLesson.findMany({
    where: {
      status: { not: 'CANCELLED' },
      teachers: { some: { teacherId: args.toId } },
      OR: spans.map((span) => ({ startsAt: { lt: span.endsAt }, endsAt: { gt: span.startsAt } })),
    },
    select: { startsAt: true, endsAt: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } },
    orderBy: { startsAt: 'asc' },
  });
  for (const row of ahead) {
    const span = timeOf.get(row.sitting.bookingId!)!;
    const date = localDateOf(span.startsAt, args.timezone);
    const overlaps = (other: { startsAt: Date; endsAt: Date }): boolean => other.startsAt < span.endsAt && span.startsAt < other.endsAt;
    const found: HandoverConflict[] = [
      ...theirs
        .filter((other) => overlaps(timeOf.get(other.sitting.bookingId!)!))
        .map((other): HandoverConflict => {
          const held = timeOf.get(other.sitting.bookingId!)!;
          return { kind: 'EXAM', label: other.sitting.exam.name, startDate: date, startTime: wall(held.startsAt, args.timezone).clock, endTime: wall(held.endsAt, args.timezone).clock };
        }),
      ...lessons
        .filter(overlaps)
        .map((lesson): HandoverConflict => ({ kind: 'LESSON', subjectName: lesson.subject.name, groupName: lesson.studentGroup.name, startDate: date, startTime: wall(lesson.startsAt, args.timezone).clock, endTime: wall(lesson.endsAt, args.timezone).clock })),
      ...args.unavailable(weekdayOf(date), { startTime: wall(span.startsAt, args.timezone).time, endTime: wall(span.endsAt, args.timezone).time }).map((hit) => ({ ...hit, startDate: date })),
    ];
    out.set(row.examId, [...(out.get(row.examId) ?? []), ...found]);
  }
  return out;
}

/** Who teaches a lesson after the handover: the successor in the leaving teacher's places, and in one place when they stand in both. */
function teachersAfter(lesson: { teacherId: string | null; coTeacherId: string | null }, fromId: string, toId: string): { teacherId: string | null; coTeacherId: string | null } {
  const teacherId = lesson.teacherId === fromId ? toId : lesson.teacherId;
  const coTeacherId = lesson.coTeacherId === fromId ? toId : lesson.coTeacherId;
  return { teacherId, coTeacherId: coTeacherId === teacherId ? null : coTeacherId };
}

function conflictOf(obstacle: TeacherObstacle): HandoverConflict {
  switch (obstacle.kind) {
    case 'LESSON':
    case 'CHANGEOVER': {
      const other = obstacle.other;
      return other
        ? {
            kind: obstacle.kind,
            ...(obstacle.minutes === undefined ? {} : { minutes: obstacle.minutes }),
            subjectName: other.subjectName,
            groupName: other.groupName,
            dayOfWeek: other.dayOfWeek,
            startTime: clock(other.startTime),
            endTime: clock(other.endTime),
            recurrence: other.recurrence as LessonRecurrence,
            startDate: asDayOrNull(other.startDate),
            endDate: asDayOrNull(other.endDate),
          }
        : { kind: obstacle.kind, ...(obstacle.minutes === undefined ? {} : { minutes: obstacle.minutes }) };
    }
    case 'UNAVAILABLE':
      return { kind: 'UNAVAILABLE' };
    case 'SUPERVISION':
      return {
        kind: 'SUPERVISION',
        areaName: obstacle.areaName,
        dayOfWeek: obstacle.dayOfWeek,
        startTime: clock(obstacle.startTime),
        endTime: clock(obstacle.endTime),
        startDate: asDayOrNull(obstacle.validFrom),
        endDate: asDayOrNull(obstacle.validTo),
      };
    case 'OTHER_SCHOOL':
      return { kind: 'OTHER_SCHOOL', label: obstacle.schools.join(', '), dayOfWeek: obstacle.dayOfWeek, startTime: obstacle.startTime, endTime: obstacle.endTime };
    case 'NOT_QUALIFIED':
      return { kind: 'NOT_QUALIFIED', params: obstacle.params as Record<string, string | number> };
  }
}

function shiftHit(shift: { dayOfWeek: number; startTime: Date; endTime: Date; area: { name: string } }): HandoverConflict {
  return { kind: 'SUPERVISION', areaName: shift.area.name, dayOfWeek: shift.dayOfWeek, startTime: clock(shift.startTime), endTime: clock(shift.endTime) };
}
