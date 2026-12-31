import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { LessonRecurrence, PrismaClient, TeacherDutyKind } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { lunchWarningsOf, type LessonRefusalParams } from '../calendar/lesson-judge';
import type { LessonWindow } from '../calendar/lesson-weeks';
import { MasterLessonsService } from '../calendar/master-lessons.service';
import { judgeTeacherChanges, rowsOnStandingLessons, type TeacherChange, type TeacherObstacle } from '../calendar/teacher-change-judge';
import { ConflictReads } from '../calendar/conflict-reads';
import { readRowsOfYear } from '../calendar/lunch-break-reads';
import { readClosedWeeks } from '../calendar/school-weeks';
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
import { YEAR_PLACEMENT_COUNTS } from '../common/placement-locks';
import { todayInZone } from '../common/utils/time';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { readDirectReachFacts, mustAsk } from '../publication/direct-reach';
import { publishModeOf, type PublishMode } from '../publication/publish-mode';
import { schoolTimezone } from '../cover/cover-context';
import { profileWrites } from '../auth/admin-areas';
import { teachesLike } from '../staffing/teaching-staff';
import { readsHr } from '../staffing/hr-visibility';
import { readLoadInput } from '../staffing/load-input';
import { readScopeVersions, withScopeAssessments } from '../staffing/assignment-scope-reader';
import { readCheckPolicy } from '../staffing/staffing-enforcement';
import { scopeModeOf } from '../staffing/staffing-checks';
import { weeklyMinutesOf } from '../common/lesson-lengths';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { HandoverPreviewDto } from './dto/handover-preview.dto';
import { handoverHash } from './handover-hash';
import { handoverViews } from './handover-history';
import { readHandoverEntries, readHandoverHistory } from './handover-history.read';
import type { HandoverPostView } from '../optimization/interfaces/week-check.interface';
import { fromDateInput, handoverDutyRow, handoverShiftRow, judgePostsOfHandover, loadFigureOf, yearDaysReader, type HandoverFinding, type LoadFigure } from './handover-load';
import {
  cutOfLesson,
  datedAction,
  datesMeet,
  postRoles,
  shiftChange,
  type DatedAction,
  type PostRole,
  type RowClass,
  handoverPost,
  teachersAfter,
  twiceOnPost,
} from './handover-plan';
import { classifyDatedRows, holdsForSuccessor, joinsSuccessor, settleRows, writesRow, type Booked } from './teacher-handover.rows';
import { rowsAwaitingPublication } from './teacher-handover.published';
import { REFUSES_THE_PLACEMENT_TOO, rowsTakenByCut } from './teacher-handover.placements';
import { newRowClashes } from './row-clashes';
import { keptOffRows } from '../cover/cover-decisions';
import {
  APPOINTER_AREAS,
  coverClashDate,
  notTheirExamsRow,
  compareNames,
  readExamFacts,
  readSubstituteCovers,
  readWeeklyUnavailable,
  unavailableAmong,
  wall,
  type ClassBlock,
  type ExamBlock,
  type ExamStatus,
  type RunMoves,
  type ShiftBlock,
} from './teacher-handover.rest';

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
  /** Förlagda lessons the successor cannot take: their posts go over, so Generera refuses the year while they stand (the förläggning means the post's teacher). */
  | 'PLACED_LESSON_REFUSES_GENERATE'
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
  /** Utkast: of the busy rows, those of a lesson that goes over get the successor at the publication all the same (it asks nobody what else they hold), who then has two lessons at once. */
  | 'DRAFT_BUSY_ROWS_FOLLOW_PUBLISH'
  /** Direkt, and the school has not answered whether changes may reach families: the answer is asked before the handover. */
  | 'DIRECT_ASK'
  /** Samlästa lessons follow when any of their classes' posts is chosen. */
  | 'SHARED_LESSONS'
  /** A lesson and a förläggning the successor holds at one time: Generera refuses while the two stand. Told, and nothing is refused. */
  | 'LESSON_ON_PLACEMENT'
  /** Two förläggningar the successor holds at one time because a post goes over: Generera refuses while both stand. Told, and nothing is refused. */
  | 'PLACEMENTS_CLASH'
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

/** A post's change of teacher from a date: who left it and who took it, by name. Null: that side had nobody, or the person is gone. */
export interface HandoverChange {
  fromDate: string;
  from: string | null;
  to: string | null;
}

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
  kind: 'LESSON' | 'CHANGEOVER' | 'UNAVAILABLE' | 'SUPERVISION' | 'DUTY' | 'OTHER_SCHOOL' | 'BOARD_DECISION' | 'NOT_QUALIFIED' | 'EXAM' | 'ABSENT' | 'BOOKED' | 'NOT_DECLARED';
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
  /** The duty's fixed weekly times, which the successor is given: Generera reads them the whole year. */
  times: { dayOfWeek: number; startTime: string; endTime: string }[];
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
  /** Why the pass would stay with the leaving teacher though chosen: a decision on the vikarietavla, or a pass of the successor's at the same time. */
  blocked: ShiftBlock | null;
  conflicts: HandoverConflict[];
}

export interface HandoverClass {
  groupId: string;
  groupName: string;
  successorAlready: boolean;
  /** The successor's appointment no longer runs: the administrator it runs as is gone, or writes less. */
  successorLapsed: boolean;
  selected: boolean;
  /** Why the klasslärarskap would stay with the leaving teacher though chosen. */
  blocked: ClassBlock | null;
  /** Chosen: the successor is appointed now. */
  adds: boolean;
  /** Chosen, and the date is today or passed: the leaving teacher's appointment is taken away. */
  removes: boolean;
  /** The leaving teacher's drafts of the class still waiting: they are not removed. */
  drafts: number;
}

export interface HandoverExam {
  examId: string;
  name: string;
  windowFrom: string;
  windowTo: string;
  /** The day of the booked sitting; null before it is booked. */
  date: string | null;
  successorAlready: boolean;
  selected: boolean;
  /** GOES: the vakt goes over. ENDED: the sitting is before the date. LEFT: it stays, for `blocked`. */
  status: ExamStatus;
  blocked: ExamBlock | null;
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
  /** Rows of lessons that do go, at a time the successor already has a lesson: they stay with the leaving teacher, since nobody is put on two at once. Listed in `busyRows`. In Utkast a publication moves them over: DRAFT_BUSY_ROWS_FOLLOW_PUBLISH. */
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
  /** What the start sends back: the answer as it was read, hashed (handover-hash.ts). */
  hash: string;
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

/** The preview reads a teacher's whole year and asks the clash rule once per lesson; a great tjänst is some hundred statements. */
export const HANDOVER_PREVIEW_TIMEOUT_MS = 60_000;

const asDay = (value: Date): string => value.toISOString().slice(0, 10);
const asDayOrNull = (value: Date | null): string | null => (value === null ? null : asDay(value));
const clock = (value: Date): string => value.toISOString().slice(11, 16);
const minutesOf = (value: Date): number => value.getUTCHours() * 60 + value.getUTCMinutes();
const clockOfMinutes = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const isDay = (value: string): boolean => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && asDay(parsed) === value;
};

const overlapsClock = (a: { startTime: Date; endTime: Date }, b: { startTime: Date; endTime: Date }): boolean =>
  minutesOf(a.startTime) < minutesOf(b.endTime) && minutesOf(b.startTime) < minutesOf(a.endTime);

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

  /** `GET /api/v1/teacher-handovers/history?requirementId=` — the post's changes of teacher by a date, oldest first, by name: what the dialog that splits the post into halves says. */
  async postHistory(requirementId: string, user: AuthenticatedUser): Promise<{ changes: HandoverChange[] }> {
    return this.prisma.withRls(user, async (tx) => {
      const entries = await readHandoverEntries(tx, [requirementId]);
      if (entries.length === 0) return { changes: [] };
      const ids = [...new Set(entries.flatMap((entry) => [entry.fromTeacherId, entry.toTeacherId]).filter((id): id is string => id !== null))];
      const people = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } });
      const names = new Map(people.map((person) => [person.id, `${person.firstName} ${person.lastName}`]));
      const nameOf = (id: string | null): string | null => (id === null ? null : (names.get(id) ?? null));
      return { changes: entries.map((entry) => ({ fromDate: entry.fromDate, from: nameOf(entry.fromTeacherId), to: nameOf(entry.toTeacherId) })) };
    });
  }

  async preview(dto: HandoverPreviewDto, user: AuthenticatedUser): Promise<HandoverPreview> {
    if (dto.fromTeacherId === dto.toTeacherId) {
      throw new BadRequestException({ message: 'Efterträdaren är samma person som den som slutar.', code: TEACHER_HANDOVER_SAME_TEACHER });
    }
    if (!isDay(dto.fromDate)) {
      throw new BadRequestException({ message: `fromDate: ${dto.fromDate} är inget datum.`, code: DATE_INVALID, params: { value: dto.fromDate, kind: 'NO_SUCH_DATE' } });
    }
    return this.prisma.withRls(user, (tx) => this.readIn(tx, dto, user), { timeoutMs: HANDOVER_PREVIEW_TIMEOUT_MS });
  }

  /** Pröva's read in the caller's transaction: the start runs it again under the year's lock. */
  async readIn(tx: PrismaClient, dto: HandoverPreviewDto, user: AuthenticatedUser): Promise<HandoverPreview> {
    const schoolId = requireSchoolId(user);
    const year = await tx.academicYear.findUnique({ where: { id: dto.academicYearId }, select: { id: true, startDate: true, endDate: true, _count: { select: YEAR_PLACEMENT_COUNTS } } });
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
    const bothDutyRows = (
      await tx.teacherDuty.findMany({
        where: { academicYearId: dto.academicYearId, userId: { in: teachers } },
        include: { slots: { select: { availabilityConstraint: { select: { dayOfWeek: true, startTime: true, endTime: true } } } } },
        orderBy: [{ label: 'asc' }, { id: 'asc' }],
      })
      // The times come in no order of the database's, and are said in a sentence: by day and hour.
    ).map((row) => ({
      ...row,
      slots: [...row.slots].sort(
        ({ availabilityConstraint: a }, { availabilityConstraint: b }) => (a.dayOfWeek ?? 0) - (b.dayOfWeek ?? 0) || a.startTime.getTime() - b.startTime.getTime() || a.endTime.getTime() - b.endTime.getTime(),
      ),
    }));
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
      select: { userId: true, studentGroupId: true, appointedByUserId: true },
    });
    const classNames = new Map(
      (appointments.length === 0
        ? []
        : await tx.studentGroup.findMany({ where: { id: { in: appointments.map((row) => row.studentGroupId) } }, select: { id: true, name: true } })
      ).map((group) => [group.id, group.name]),
    );
    const leavingClasses = appointments
      .filter((row) => row.userId === fromTeacher.id)
      .sort((a, b) => compareNames(classNames.get(a.studentGroupId) ?? '', classNames.get(b.studentGroupId) ?? '') || a.studentGroupId.localeCompare(b.studentGroupId));
    // A klasslärare is let into the class at once: the box is not ticked for a date ahead unless it is asked for.
    const chosenClasses = chosen(dto.classGroupIds ?? (fromDate > today ? [] : undefined), leavingClasses.map((row) => row.studentGroupId));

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
    const yearDaysOf = yearDaysReader(breaks, yearStart, yearEnd);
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
    // Chosen and over before the date: nothing of the lesson changes, but a row of it moved to the date or later goes with the rest.
    const overButChosen = new Set<string>();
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
      if (selected && entry.status === 'ENDED') overButChosen.add(lesson.id);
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
    // The förläggningar as they will stand: those of the posts that go have the successor. Read only where the year has any.
    const rowsOfYear =
      (year._count?.teachingRequirements ?? 0) + (year._count?.teachingBlocks ?? 0) > 0 && (moving.length > 0 || movedPosts.size > 0)
        ? await readRowsOfYear(tx, { academicYearId: dto.academicYearId, schoolId }, new ConflictReads())
        : undefined;
    const successorOf = (id: string | undefined): string | undefined => (id === fromTeacher.id ? toTeacher.id : id);
    const rowsAfter = rowsOfYear && {
      countedByRow: rowsOfYear.countedByRow,
      placements: rowsOfYear.placements.map((row) =>
        row.postId !== undefined && movedPosts.has(row.postId)
          ? { ...row, ...(row.teacherId ? { teacherId: successorOf(row.teacherId)! } : {}), ...(row.coTeacherId ? { coTeacherId: successorOf(row.coTeacherId)! } : {}) }
          : row,
      ),
    };
    const world = { academicYearId: dto.academicYearId, schoolId, basis, year: { startDate: yearStart, endDate: yearEnd }, ...(rowsAfter ? { placed: async () => rowsAfter } : {}) };
    const verdicts = await judgeTeacherChanges(tx, this.masters, world, changes);
    // A förläggning that goes with its post, with no lesson written from it, may stand on a lesson the successor has already and Generera keeps.
    // A row whose written lesson says something else (apart: the row or the lesson moved, or the lesson is parked) is said by no lesson: Generera holds the row.
    const apart: ReadonlySet<string> = rowsOfYear?.apart ?? new Set();
    const written = new Set([...(rowsAfter?.countedByRow ?? [])].filter(([lessonId]) => !apart.has(lessonId)).map(([, rowId]) => rowId));
    const newToSuccessor = (rowsAfter?.placements ?? []).filter(
      (row, index) => row !== rowsOfYear!.placements[index] && !written.has(row.id) && (row.teacherId === toTeacher.id || row.coTeacherId === toTeacher.id),
    );
    const onStanding = await rowsOnStandingLessons(
      tx,
      this.masters,
      world,
      toTeacher.id,
      // The successor's own written lesson that is apart from its row is rewritten by Generera, so it stands nowhere.
      successorLessons.filter((lesson) => !(lesson.fromPlacement && apart.has(lesson.id)) && !(lesson.isGenerated && !lesson.isLocked && !lesson.fromPlacement && lesson.extraGroups.length === 0 && lesson.participants.length === 0)),
      newToSuccessor,
    );
    verdicts.forEach((verdict, index) => {
      const { entry } = moving[index]!;
      entry.conflicts = verdict.obstacles.map(conflictOf);
      if (!verdict.ok) entry.status = 'CLASH';
    });
    // Two förläggningar of the successor's at one time, that the handover makes (row-clashes.ts). A row that a cut takes away stands no more.
    const gone = rowsTakenByCut(
      rowsAfter?.placements ?? [],
      moving.flatMap(({ lesson, entry }) => (lesson.fromPlacement && entry.cut === 'AT_WEEK' && entry.status === 'GOES' ? [lesson] : [])),
      toTeacher.id,
    );
    const rowClashes = rowsAfter
      ? await newRowClashes(
          rowsOfYear!.placements.filter((row) => !gone.has(row.id)),
          rowsAfter.placements.filter((row) => !gone.has(row.id)),
          toTeacher.id,
          () => readClosedWeeks(tx, dto.academicYearId),
        )
      : [];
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
    const successorBlocked = dutyRows.length === 0 && leavingShifts.length === 0 ? [] : await readWeeklyUnavailable(tx, dto.academicYearId, toTeacher.id);
    const unavailableOfSuccessor = unavailableAmong(successorBlocked);
    const successorCovers = leavingShifts.length === 0 ? [] : await readSubstituteCovers(tx, toTeacher.id);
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
        times: duty.slots.map(({ availabilityConstraint: at }) => ({ dayOfWeek: at.dayOfWeek ?? 0, startTime: clock(at.startTime), endTime: clock(at.endTime) })),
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
    const passesKept = new Set<string>();
    const shifts: HandoverShift[] = leavingShifts.map((shift) => {
      const { action, changesFrom } = shiftChange(asDayOrNull(shift.validFrom), asDayOrNull(shift.validTo), fromDate, { startDate: yearStart, endDate: yearEnd }, shift.dayOfWeek);
      const selected = chosenShifts.has(shift.id);
      const from = changesFrom ?? fromDate;
      const to = asDayOrNull(shift.validTo);
      const moves = selected && action !== 'ENDED';
      const decided = decisions.find((row) => row.shiftId === shift.id && asDay(row.date) >= from);
      const covered = moves ? coverClashDate(shift, from, to ?? yearEnd, successorCovers, timezone) : null;
      const meets = shiftsOfSuccessor(shift.dayOfWeek, shift, from, to);
      const blocked: ShiftBlock | null = !moves ? null : decided || covered !== null ? 'BOARD_DECISION' : meets.length > 0 ? 'SUPERVISION' : null;
      // For the load: a pass that cannot go is not the successor's, asked without the date's say in whether any of it is left (the year's figure moves what has not ended).
      if (decided || covered !== null || meets.length > 0) passesKept.add(shift.id);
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
        blocked,
        conflicts: moves
          ? [
              ...lessonsOfSuccessor(shift.dayOfWeek, shift, from, to),
              ...meets,
              ...unavailableOfSuccessor(shift.dayOfWeek, shift),
              // Every decision from the first pass that changes hands stands in the way, and a pass the successor has taken as vikarie at its time.
              ...[...(decided ? [asDay(decided.date)] : []), ...(covered !== null ? [covered] : [])]
                .slice(0, 1)
                .map((date): HandoverConflict => ({ kind: 'BOARD_DECISION', label: date, dayOfWeek: shift.dayOfWeek, startTime: clock(shift.startTime), endTime: clock(shift.endTime) })),
            ]
          : [],
      };
    });
    // Asked only of classes the leaving teacher has: the successor's appointment may have lapsed, and the leaving teacher may have drafts waiting.
    const successorAppointed = appointments.filter((row) => row.userId === toTeacher.id && leavingClasses.some((mine) => mine.studentGroupId === row.studentGroupId));
    const appointerIds = successorAppointed.flatMap((row) => (row.appointedByUserId ? [row.appointedByUserId] : []));
    const appointers = appointerIds.length === 0 ? [] : await tx.user.findMany({ where: { id: { in: appointerIds } }, select: { id: true, role: true, isActive: true, adminProfile: true } });
    const runs = (appointerId: string | null): boolean => {
      const appointer = appointers.find((row) => row.id === appointerId);
      return appointer !== undefined && appointer.role === 'SCHOOL_ADMIN' && appointer.isActive && APPOINTER_AREAS.every((area) => profileWrites(appointer.adminProfile, area));
    };
    const drafts =
      leavingClasses.length === 0
        ? []
        : await tx.classTeacherChange.findMany({ where: { authorId: fromTeacher.id, status: 'DRAFT', studentGroupId: { in: leavingClasses.map((row) => row.studentGroupId) } }, select: { studentGroupId: true } });
    const canAppoint = APPOINTER_AREAS.every((area) => profileWrites(user.adminProfile, area));
    const classes: HandoverClass[] = leavingClasses.map((row) => {
      const successor = successorAppointed.find((other) => other.studentGroupId === row.studentGroupId);
      const selected = chosenClasses.has(row.studentGroupId);
      // A klasslärare is a TEACHER (Administratör som lärare, beslut 4): a teaching administrator takes the lessons over and not the class.
      const blocked: ClassBlock | null = toTeacher.role !== 'TEACHER' ? 'SUCCESSOR_NOT_CLASS_TEACHER' : successor === undefined && !canAppoint ? 'APPOINTER_CANNOT_RUN' : null;
      return {
        groupId: row.studentGroupId,
        groupName: classNames.get(row.studentGroupId) ?? '',
        successorAlready: successor !== undefined,
        successorLapsed: successor !== undefined && !runs(successor.appointedByUserId),
        selected,
        blocked,
        adds: selected && blocked === null && successor === undefined,
        removes: selected && blocked === null && fromDate <= today,
        drafts: drafts.filter((draft) => draft.studentGroupId === row.studentGroupId).length,
      };
    });
    // ------------------------------------------------------------------ calendar
    // Every dated row from the date that concerns the two: the leaving teacher's lessons, and whatever they stand on. Each row is in one group, so the groups add up to the rows. Only what
    // really goes moves: a lesson that clashes keeps its rows. A row follows its own date, wherever its lesson is cut (teacher-handover.rows.ts, which the job writes by).
    const going = moving.filter(({ entry }) => entry.status === 'GOES');
    const movingIds = new Set([...going.map(({ lesson }) => lesson.id), ...overButChosen]);
    const clashingIds = new Set(moving.filter(({ entry }) => entry.status === 'CLASH').map(({ lesson }) => lesson.id));
    const leavingIds = new Set(leavingLessons.map((lesson) => lesson.id));
    const datesAhead = { gte: new Date(`${fromDate}T00:00:00.000Z`), lte: year.endDate };
    const datedRows = await tx.calendarLesson.findMany({
      where: {
        schoolId,
        date: datesAhead,
        OR: [{ masterLessonId: { in: [...leavingIds] } }, { teachers: { some: { teacherId: fromTeacher.id } } }],
        // The rows of an exam they invigilate follow its vakter (the last step).
        ...notTheirExamsRow(fromTeacher.id),
      },
      select: {
        id: true,
        date: true,
        movedFromDate: true,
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
    // In Utkast the draft may have taken a lesson from the leaving teacher without it being published: those rows are the publication's, not ones added by hand.
    const awaitingIds = everything
      ? await rowsAwaitingPublication(tx, { schoolId, academicYearId: dto.academicYearId }, fromTeacher.id, datedRows.filter((row) => row.masterLessonId === null || !leavingIds.has(row.masterLessonId)))
      : new Set<string>();
    const { classified, clashing: clashingRows, passedWithAttendance } = classifyDatedRows(datedRows, {
      fromId: fromTeacher.id,
      toId: toTeacher.id,
      now: new Date(),
      movingIds,
      leavingIds,
      clashingIds,
      everything,
      awaitingIds,
    });
    const clashing = clashingRows.length;

    // Only when a row would put the successor on a lesson, or one they are to hold: only then is their own calendar asked.
    const asked = classified.some((entry) => joinsSuccessor(entry, toTeacher.id) || holdsForSuccessor(entry));
    // What the successor already has, by date: the rows the vikarie rule asks of a substitute (CalendarLessonsService.teacherHasClash), and each row that goes over joins them.
    const theirRows: Booked[] = asked
      ? await tx.calendarLesson.findMany({
          where: { schoolId, date: datesAhead, status: { in: ['SCHEDULED', 'COMPLETED'] }, teachers: { some: { teacherId: toTeacher.id } } },
          select: { id: true, date: true, startsAt: true, endsAt: true, subjectId: true, studentGroupId: true },
          orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        })
      : [];
    const successorAbsences = asked
      ? await tx.teacherAbsence.findMany({ where: { userId: toTeacher.id, status: 'ACTIVE', endsAt: { gt: datesAhead.gte } }, select: { startsAt: true, endsAt: true } })
      : [];
    const settled = settleRows(classified, theirRows, toTeacher.id);
    const left = settled.busy;
    // A row of a lesson that goes over is written by the publication in Utkast, whatever the successor holds then; a hand-made row and a vikarie's are the job's or nobody's.
    const leftIds = new Set(left.map(({ row }) => row.id));
    const busyAtPublish = classified.filter((entry) => entry.kind === 'TAKEN_OVER' && leftIds.has(entry.row.id)).length;
    let absentRows = 0;
    let firstAbsent: string | null = null;
    for (const entry of settled.going) {
      const { row, kind } = entry;
      // Their own absence takes nothing from the handover: the lesson is theirs, and the school needs a vikarie for it.
      if (holdsForSuccessor(entry) && successorAbsences.some((absence) => absence.startsAt < row.endsAt && row.startsAt < absence.endsAt)) {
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

    // ------------------------------------------------------------------ exams
    // Asked last of the four, as the run takes them: the successor has then the dated lessons, the uppdrag's times and the passes it gives them. In Utkast the rows of the
    // grundschema wait for the publication, a vikarie's aside (teacher-handover.step.ts).
    const mode = await publishModeOf(tx, schoolId);
    const given = async (): Promise<RunMoves> => {
      const joined = settled.going.filter(
        (entry) =>
          joinsSuccessor(entry, toTeacher.id) &&
          writesRow(entry, fromTeacher.id, toTeacher.id) &&
          (mode !== 'DRAFT' || entry.kind === 'MANUAL' || entry.row.teachers.some((teacher) => teacher.role === 'SUBSTITUTE')),
      );
      const keptOff = await keptOffRows(tx, joined.map((entry) => entry.row.id));
      return {
        lessons: joined
          .filter(({ row }) => !keptOff.get(row.id)?.has(toTeacher.id))
          .map(({ row }) => ({ id: row.id, date: asDay(row.date), start: row.startsAt.getTime(), end: row.endsAt.getTime(), status: row.status, cancelCause: null, studentGroupId: row.studentGroupId, subjectId: row.subjectId, roomId: null })),
        duties: dutyRows.flatMap((row) => {
          const entry = duties.find((duty) => duty.dutyId === row.id)!;
          if (!entry.selected || entry.action === 'ENDED') return [];
          return [{ label: row.label, validFrom: entry.action === 'SPLIT' ? fromDate : entry.validFrom, validTo: entry.validTo, times: row.slots.map((slot) => slot.availabilityConstraint) }];
        }),
        passes: leavingShifts.flatMap((row) => {
          const entry = shifts.find((shift) => shift.shiftId === row.id)!;
          if (!entry.selected || entry.action === 'ENDED' || entry.blocked !== null) return [];
          return [{ dayOfWeek: row.dayOfWeek, startTime: row.startTime, endTime: row.endTime, validFrom: entry.action === 'SPLIT' ? entry.changesFrom : entry.validFrom, validTo: entry.validTo }];
        }),
      };
    };
    const examFacts = await readExamFacts(tx, {
      schoolId,
      academicYearId: dto.academicYearId,
      fromId: fromTeacher.id,
      toId: toTeacher.id,
      fromDate,
      timezone,
      moves: given,
    });
    const chosenExams = chosen(dto.examIds, examFacts.map((fact) => fact.examId));
    const exams: HandoverExam[] = examFacts.map((fact) => ({
      examId: fact.examId,
      name: fact.name,
      windowFrom: fact.windowFrom,
      windowTo: fact.windowTo,
      date: fact.date,
      successorAlready: fact.successorAlready,
      selected: chosenExams.has(fact.examId),
      status: fact.status,
      blocked: fact.blocked,
      conflicts: chosenExams.has(fact.examId) && !fact.successorAlready ? fact.conflicts : [],
    }));

    // ------------------------------------------------------------------ load: the whole year, and the year from the date
    const { after, yearFindings, fromDateFindings } = judgePostsOfHandover({
      input,
      fromId: fromTeacher.id,
      toId: toTeacher.id,
      requirementIds: movedPosts,
      duties: bothDutyRows.map(handoverDutyRow),
      dutyIds: chosenDuties,
      shifts: shiftRows.map(handoverShiftRow),
      shiftIds: new Set([...chosenShifts].filter((id) => !passesKept.has(id))),
      inactiveFrom: new Map(
        people.filter((row) => !row.isActive && row.deactivatedAt !== null).map((row) => [row.id, asDay(todayInZone(timezone, row.deactivatedAt!))]),
      ),
      fromDate,
      yearStart,
      policy,
      ...(scopeVersions ? { scopeVersions } : {}),
      showsPeriods,
    });
    const figuresOf = (userId: string): HandoverFigures => ({
      before: loadFigureOf(input, userId, showsPeriods),
      year: loadFigureOf(after, userId, showsPeriods),
      // Without HR-läs the figure from the date is the year's: its verdict would otherwise change where a period ends.
      fromDate: showsPeriods ? loadFigureOf(fromDateInput(after, fromDate), userId, showsPeriods) : loadFigureOf(after, userId, showsPeriods),
    });
    const notQualified = (finding: { code: string }): boolean => finding.code.startsWith('STAFF_TEACHER_NOT_QUALIFIED');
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
    const refusing = countOf((lesson) => lesson.isPlaced && !lesson.postless && lesson.status === 'CLASH' && lesson.conflicts.some((conflict) => REFUSES_THE_PLACEMENT_TOO.has(conflict.kind)));
    if (refusing > 0) note('PLACED_LESSON_REFUSES_GENERATE', { count: refusing });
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
    // A lesson and a förläggning of the successor's at one time, either way round: told, and nothing is refused.
    const onPlacement = [...verdicts.flatMap((verdict, index) => (verdict.onPlacements ?? []).map((row) => ({ lesson: moving[index]!.lesson, row }))), ...onStanding];
    for (const { lesson, row } of onPlacement) {
      note('LESSON_ON_PLACEMENT', {
        subjectName: lesson.subject.name,
        groupName: lesson.studentGroup.name,
        day: lesson.dayOfWeek,
        start: clock(lesson.startTime),
        placedSubject: row.subjectName ?? '',
        placedClass: row.groupName ?? '',
        placedStart: clockOfMinutes(row.startMinutes),
        placedEnd: clockOfMinutes(row.endMinutes),
        // 1 where the two do not share the clock: only the changeover between lessons does not fit.
        near: minutesOf(lesson.startTime) < row.endMinutes && row.startMinutes < minutesOf(lesson.endTime) ? 0 : 1,
      });
    }
    for (const { moved, other } of rowClashes) {
      note('PLACEMENTS_CLASH', {
        day: moved.dayOfWeek,
        placedSubject: moved.subjectName ?? '',
        placedClass: moved.groupName ?? '',
        start: clockOfMinutes(moved.startMinutes),
        end: clockOfMinutes(moved.endMinutes),
        otherSubject: other.subjectName ?? '',
        otherClass: other.groupName ?? '',
        otherStart: clockOfMinutes(other.startMinutes),
        otherEnd: clockOfMinutes(other.endMinutes),
      });
    }
    for (const post of posts) if (post.selected && post.status === 'ON_POST') note('POST_KEPT_SHARED', { group: post.groupName, subject: post.subjectName });
    // Said of every class that cannot go over, ticked or not: a date ahead leaves the box unticked.
    const keptClasses = classes.filter((row) => row.blocked === 'SUCCESSOR_NOT_CLASS_TEACHER').length;
    if (keptClasses > 0) note('CLASSES_KEPT', { count: keptClasses });
    if (calendar.manual > 0) note('MANUAL_ROWS', { count: calendar.manual });
    if (calendar.leavingSubstitutes > 0) note('LEAVING_SUBSTITUTES', { count: calendar.leavingSubstitutes });
    if (absences > 0) note('LEAVING_ABSENCES', { count: absences });
    if (firstAbsent !== null) note('SUCCESSOR_ABSENT', { count: absentRows, first: firstAbsent });
    if (!showsPeriods && fromDateFindings.some((finding) => finding.mode === 'REFUSE' && !notQualified(finding))) note('REFUSED_ON_WHOLE_YEAR');
    if (mode === 'DRAFT') note('DRAFT_ROWS_FOLLOW_PUBLISH');
    if (mode === 'DRAFT' && busyAtPublish > 0) note('DRAFT_BUSY_ROWS_FOLLOW_PUBLISH', { count: busyAtPublish });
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

    const answer: Omit<HandoverPreview, 'hash'> = {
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
        shifts: shifts.filter((shift) => shift.selected && shift.action !== 'ENDED' && shift.blocked === null).length,
        // A class the run writes something of: the successor appointed now, or the leaving teacher taken off.
        classes: classes.filter((row) => row.adds || row.removes).length,
        exams: exams.filter((row) => row.selected && row.status === 'GOES').length,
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
    return { hash: handoverHash(answer), ...answer };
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

/** Who teaches a lesson after the handover: the successor in the leaving teacher's places, and in one place when they stand in both. */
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
