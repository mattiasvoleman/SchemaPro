import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { LessonRecurrence, PrismaClient, TeacherDutyKind } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ConflictReads } from '../calendar/conflict-reads';
import { availabilityResourceOf } from '../calendar/lesson-judge';
import type { LessonWindow, YearDays } from '../calendar/lesson-weeks';
import { MasterLessonsService, type MasterLessonConflict } from '../calendar/master-lessons.service';
import { breakCoversGroup, breakDaysOf } from '../calendar/publish-days';
import {
  ACADEMIC_YEAR_NOT_FOUND,
  DATE_INVALID,
  TEACHER_HANDOVER_DATE_AFTER_YEAR,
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
import { schoolTimezone } from '../cover/cover-context';
import { readsHr } from '../staffing/hr-visibility';
import { readLoadInput } from '../staffing/load-input';
import { readScopeVersions } from '../staffing/assignment-scope-reader';
import { readCheckPolicy } from '../staffing/staffing-enforcement';
import { scopeModeOf } from '../staffing/staffing-checks';
import { weeklyMinutesOf } from '../common/lesson-lengths';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { HandoverPreviewDto } from './dto/handover-preview.dto';
import { fromDateInput, handoverInput, judgeHandover, loadFigureOf, type HandoverDutyRow, type HandoverFinding, type HandoverShiftRow, type LoadFigure } from './handover-load';
import {
  classifyRow,
  cutOfLesson,
  datedAction,
  datesMeet,
  postRoles,
  type DatedAction,
  type PostRole,
  type RowClass,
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
  /** Cut lessons are locked on both sides of the date, so that Generera keeps each with its teacher. */
  | 'LESSONS_GET_LOCKED'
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
  status: 'GOES' | 'ENDED';
  findings: HandoverFindingOut[];
}

export interface HandoverFindingOut {
  code: string;
  params: Record<string, string | number>;
  mode: 'WARN' | 'REFUSE';
}

export interface HandoverConflict {
  kind: 'LESSON' | 'CHANGEOVER' | 'UNAVAILABLE' | 'SUPERVISION' | 'DUTY';
  /** The other lesson (LESSON, CHANGEOVER), the pass (SUPERVISION) or the successor's own uppdrag (DUTY). */
  label?: string;
  subjectName?: string;
  groupName?: string;
  areaName?: string;
  dayOfWeek?: number;
  startTime?: string;
  endTime?: string;
}

export interface HandoverLesson {
  lessonId: string;
  groupName: string;
  subjectName: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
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
  status: 'GOES' | 'CLASH' | 'ENDED';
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
  selected: boolean;
  conflicts: HandoverConflict[];
}

export interface HandoverClass {
  groupId: string;
  groupName: string;
  successorAlready: boolean;
  selected: boolean;
}

export interface HandoverExam {
  examId: string;
  name: string;
  windowFrom: string;
  windowTo: string;
  successorAlready: boolean;
  selected: boolean;
}

/** The dated lessons from the date: what the handover does to each, counted. */
export interface HandoverCalendar {
  takenOver: number;
  becomesOrdinary: number;
  otherSubstitute: number;
  passed: number;
  passedWithAttendance: number;
  manual: number;
  leavingSubstitutes: number;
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
  summary: { posts: number; lessons: number; lessonsClashing: number; duties: number; shifts: number; classes: number; exams: number };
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
      select: { id: true, role: true, isActive: true, deactivatedAt: true, firstName: true, lastName: true },
    });
    const person = (id: string) => {
      const row = people.find((candidate) => candidate.id === id);
      if (!row) throw new NotFoundException({ message: `Teacher ${id} not found.`, code: TEACHER_NOT_FOUND });
      return row;
    };
    const fromTeacher = person(dto.fromTeacherId);
    const toTeacher = person(dto.toTeacherId);
    if (!toTeacher.isActive || (toTeacher.role !== 'TEACHER' && toTeacher.role !== 'SCHOOL_ADMIN')) {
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
    const input = loadRead.input;

    // ------------------------------------------------------------------ posts
    const mine = input.requirements.filter((row) => postRoles(row, fromTeacher.id).length > 0);
    const chosenPosts = chosen(dto.requirementIds, mine.map((row) => row.id), 'POSTS');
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
      status: row.endDate !== null && row.endDate !== undefined && row.endDate < fromDate ? 'ENDED' : 'GOES',
      findings: [],
    }));
    const movedPosts = new Set(posts.filter((post) => post.selected && post.status === 'GOES').map((post) => post.requirementId));

    // ------------------------------------------------------------------ duties, shifts, classes, exams
    const bothDutyRows = await tx.teacherDuty.findMany({
      where: { academicYearId: dto.academicYearId, userId: { in: teachers } },
      include: { slots: { select: { availabilityConstraint: { select: { dayOfWeek: true, startTime: true, endTime: true } } } } },
      orderBy: [{ label: 'asc' }, { id: 'asc' }],
    });
    const dutyRows = bothDutyRows.filter((row) => row.userId === fromTeacher.id);
    const chosenDuties = chosen(dto.dutyIds, dutyRows.map((row) => row.id), 'DUTIES');
    const shiftRows = await tx.supervisionShift.findMany({
      where: { academicYearId: dto.academicYearId, userId: { in: teachers } },
      include: { area: { select: { name: true, countsAsTeaching: true } } },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
    });
    const leavingShifts = shiftRows.filter((row) => row.userId === fromTeacher.id);
    const successorShifts = shiftRows.filter((row) => row.userId === toTeacher.id);
    const chosenShifts = chosen(dto.supervisionShiftIds, leavingShifts.map((row) => row.id), 'SHIFTS');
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
    const chosenClasses = chosen(dto.classGroupIds, leavingClasses.map((row) => row.studentGroupId), 'CLASSES');
    const invigilations = await tx.examInvigilator.findMany({
      where: { teacherId: { in: teachers }, sitting: { exam: { academicYearId: dto.academicYearId, windowTo: { gte: new Date(`${fromDate}T00:00:00.000Z`) } } } },
      select: { teacherId: true, examId: true, sitting: { select: { exam: { select: { name: true, windowFrom: true, windowTo: true } } } } },
    });
    const leavingExams = [...new Map(invigilations.filter((row) => row.teacherId === fromTeacher.id).map((row) => [row.examId, row.sitting.exam])).entries()];
    const successorExams = new Set(invigilations.filter((row) => row.teacherId === toTeacher.id).map((row) => row.examId));
    const chosenExams = chosen(dto.examIds, leavingExams.map(([id]) => id), 'EXAMS');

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
        subject: { select: { name: true } },
        studentGroup: { select: { name: true, gradeLevel: true } },
        extraGroups: { select: { studentGroupId: true } },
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

    // With all the teacher's posts chosen every lesson of theirs goes, also one that belongs to none of them (a lesson given to them by hand). With a part chosen, only the chosen posts'
    // lessons go. So two handovers after each other take everything: the second one chooses all that is left.
    const everything = dto.requirementIds === undefined || (mine.length > 0 && mine.every((row) => chosenPosts.has(row.id)));
    const selectedPostKeys = new Set(mine.filter((row) => chosenPosts.has(row.id)).map((row) => `${row.studentGroupId}|${row.subjectId}`));
    const lessons: HandoverLesson[] = [];
    const moving: { lesson: (typeof leavingLessons)[number]; entry: HandoverLesson }[] = [];
    for (const lesson of leavingLessons) {
      const groups = [lesson.studentGroupId, ...lesson.extraGroups.map((group) => group.studentGroupId)];
      const selected = everything || groups.some((group) => selectedPostKeys.has(`${group}|${lesson.subjectId}`));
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
        roles,
        cut: cut === null || cut.kind === 'ENDED' ? null : cut.kind === 'CUT' ? 'AT_WEEK' : 'WHOLE',
        cutFrom: cut?.kind === 'CUT' ? cut.cutFrom : null,
        isLocked: lesson.isLocked,
        isPlaced: lesson.fromPlacement,
        isParked: lesson.isParked,
        blockName: block && block._count.requirements > 1 ? block.name : null,
        successorAlreadyOn: lesson.teacherId === toTeacher.id || lesson.coTeacherId === toTeacher.id,
        selected,
        status: cut?.kind === 'ENDED' ? 'ENDED' : 'GOES',
        conflicts: [],
      };
      lessons.push(entry);
      if (selected && entry.status === 'GOES' && !lesson.isParked) moving.push({ lesson, entry });
    }

    // ------------------------------------------------------------------ clashes: the clash rule itself, the successor as the lesson's teacher
    const basis = await rostersOfYear(tx, user, dto.academicYearId);
    const reads = new ConflictReads();
    const raw: { entry: HandoverLesson; hits: MasterLessonConflict[] }[] = [];
    for (const { lesson, entry } of moving) {
      const startDate = entry.cutFrom === null ? lesson.startDate : new Date(`${entry.cutFrom}T00:00:00.000Z`);
      const hits = await this.masters.findConflicts(
        tx,
        basis,
        { id: lesson.id, academicYearId: dto.academicYearId, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId },
        {
          dayOfWeek: lesson.dayOfWeek,
          startMinutes: minutesOf(lesson.startTime),
          endMinutes: minutesOf(lesson.endTime),
          teacherId: toTeacher.id,
          coTeacherId: null,
          roomId: null,
          extraGroupIds: [],
          studentIds: [],
          recurrence: lesson.recurrence as LessonRecurrence,
          startDate,
          endDate: lesson.endDate,
        },
        { reads },
      );
      raw.push({ entry, hits: hits.filter((hit) => hit.kind === 'TEACHER' || (hit.kind === 'AVAILABILITY' && availabilityResourceOf(hit.message) === 'TEACHER')) });
    }
    const otherIds = [...new Set(raw.flatMap(({ hits }) => hits.flatMap((hit) => (hit.masterLessonId ? [hit.masterLessonId] : []))))];
    const others =
      otherIds.length === 0
        ? []
        : await tx.masterLesson.findMany({
            where: { id: { in: otherIds } },
            select: { id: true, dayOfWeek: true, startTime: true, endTime: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } },
          });
    const otherById = new Map(others.map((other) => [other.id, other]));
    const lessonHit = (kind: 'LESSON' | 'CHANGEOVER', id: string | undefined): HandoverConflict => {
      const other = id === undefined ? undefined : otherById.get(id);
      return other
        ? { kind, subjectName: other.subject.name, groupName: other.studentGroup.name, dayOfWeek: other.dayOfWeek, startTime: clock(other.startTime), endTime: clock(other.endTime) }
        : { kind };
    };
    for (const { entry, hits } of raw) {
      entry.conflicts = hits.map((hit) =>
        hit.kind === 'AVAILABILITY' ? { kind: 'UNAVAILABLE' as const } : lessonHit(hit.corridorMinutes === undefined ? 'LESSON' : 'CHANGEOVER', hit.masterLessonId),
      );
    }
    // The successor's own passes, which the clash rule does not read: a rastvakt at the time of a lesson taken over.
    const shiftsOfSuccessor = (dayOfWeek: number, times: { startTime: Date; endTime: Date }, from: string | null, to: string | null): HandoverConflict[] =>
      successorShifts
        .filter(
          (shift) =>
            shift.dayOfWeek === dayOfWeek &&
            overlapsClock(shift, times) &&
            datesMeet({ from, to }, { from: asDayOrNull(shift.validFrom), to: asDayOrNull(shift.validTo) }),
        )
        .map(shiftHit);
    for (const { lesson, entry } of moving) {
      entry.conflicts.push(...shiftsOfSuccessor(lesson.dayOfWeek, lesson, entry.cutFrom ?? asDayOrNull(lesson.startDate), asDayOrNull(lesson.endDate)));
      if (entry.conflicts.length > 0) entry.status = 'CLASH';
    }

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
    const shifts: HandoverShift[] = leavingShifts.map((shift) => {
      const action = datedAction(asDayOrNull(shift.validFrom), asDayOrNull(shift.validTo), fromDate, yearStart);
      const selected = chosenShifts.has(shift.id);
      const from = action === 'MOVE' && shift.validFrom !== null ? asDay(shift.validFrom) : fromDate;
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
        selected,
        conflicts:
          selected && action !== 'ENDED'
            ? [...lessonsOfSuccessor(shift.dayOfWeek, shift, from, to), ...shiftsOfSuccessor(shift.dayOfWeek, shift, from, to)]
            : [],
      };
    });
    const classes: HandoverClass[] = leavingClasses.map((row) => ({
      groupId: row.studentGroupId,
      groupName: classNames.get(row.studentGroupId) ?? '',
      successorAlready: appointments.some((other) => other.userId === toTeacher.id && other.studentGroupId === row.studentGroupId),
      selected: chosenClasses.has(row.studentGroupId),
    }));
    const exams: HandoverExam[] = leavingExams.map(([examId, exam]) => ({
      examId,
      name: exam.name,
      windowFrom: asDay(exam.windowFrom),
      windowTo: asDay(exam.windowTo),
      successorAlready: successorExams.has(examId),
      selected: chosenExams.has(examId),
    }));

    // ------------------------------------------------------------------ calendar
    const movingIds = new Set(moving.map(({ lesson }) => lesson.id));
    const datedRows = await tx.calendarLesson.findMany({
      where: {
        date: { gte: new Date(`${fromDate}T00:00:00.000Z`), lte: year.endDate },
        status: { not: 'CANCELLED' },
        OR: [{ masterLessonId: { in: [...movingIds] } }, { teachers: { some: { teacherId: fromTeacher.id } } }],
      },
      select: { startsAt: true, masterLessonId: true, teachers: { select: { teacherId: true, role: true } }, _count: { select: { attendanceRecords: true } } },
    });
    const counts: Record<RowClass, number> = { TAKEN_OVER: 0, BECOMES_ORDINARY: 0, OTHER_SUBSTITUTE: 0, PASSED: 0, MANUAL: 0, LEAVING_SUBSTITUTES: 0, UNTOUCHED: 0 };
    let passedWithAttendance = 0;
    const now = new Date();
    for (const row of datedRows) {
      const hasAttendance = row._count.attendanceRecords > 0;
      const kind = classifyRow(
        { startsAt: row.startsAt, masterLessonId: row.masterLessonId, hasAttendance, teachers: row.teachers },
        { fromId: fromTeacher.id, toId: toTeacher.id, now, lessonsMoved: movingIds, everything },
      );
      if (kind === null) continue;
      counts[kind] += 1;
      if (kind === 'PASSED' && hasAttendance) passedWithAttendance += 1;
    }
    const calendar: HandoverCalendar = {
      takenOver: counts.TAKEN_OVER,
      becomesOrdinary: counts.BECOMES_ORDINARY,
      otherSubstitute: counts.OTHER_SUBSTITUTE,
      passed: counts.PASSED,
      passedWithAttendance,
      manual: counts.MANUAL,
      leavingSubstitutes: counts.LEAVING_SUBSTITUTES,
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
    const after = handoverInput(loadArgs);
    const figuresOf = (userId: string): HandoverFigures => ({
      before: loadFigureOf(input, userId, showsPeriods),
      year: loadFigureOf(after, userId, showsPeriods),
      fromDate: hideFromDate(loadFigureOf(fromDateInput(after, fromDate), userId, showsPeriods), after, userId, showsPeriods),
    });
    const scoped = { toId: toTeacher.id, requirementIds: movedPosts, policy, ...(scopeVersions ? { scopeVersions } : {}) };
    const yearFindings = judgeHandover({ before: input, after, ...scoped });
    const fromDateFindings = judgeHandover({ before: fromDateInput(input, fromDate), after: fromDateInput(after, fromDate), ...scoped });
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
    const mode = await publishModeOf(tx, schoolId);
    const facts = await readDirectReachFacts(tx, dto.academicYearId);
    const notes: HandoverNote[] = [];
    const note = (code: HandoverNoteCode, params: Record<string, string | number> = {}) => notes.push({ code, params });
    const goingLessons = lessons.filter((lesson) => lesson.selected && lesson.status !== 'ENDED');
    const countOf = (test: (lesson: HandoverLesson) => boolean): number => goingLessons.filter(test).length;
    if (dto.fromDate < yearStart) note('DATE_BEFORE_YEAR', { start: yearStart });
    if (fromDate < today) note('DATE_IN_PAST', { today });
    if (movedPosts.size > 0) note('PLANNED_LOAD_WHOLE_YEAR', { posts: movedPosts.size });
    const lockedByCut = countOf((lesson) => lesson.cut === 'AT_WEEK' && !lesson.isLocked);
    if (lockedByCut > 0) note('LESSONS_GET_LOCKED', { count: lockedByCut });
    const placed = countOf((lesson) => lesson.isPlaced);
    if (placed > 0) note('PLACED_LESSONS', { count: placed });
    const inBlock = countOf((lesson) => lesson.blockName !== null);
    if (inBlock > 0) note('BLOCK_LESSONS', { count: inBlock });
    const parked = countOf((lesson) => lesson.isParked);
    if (parked > 0) note('PARKED_LESSONS', { count: parked });
    const already = countOf((lesson) => lesson.successorAlreadyOn);
    if (already > 0) note('SUCCESSOR_ALREADY_ON', { count: already });
    if (calendar.manual > 0) note('MANUAL_ROWS', { count: calendar.manual });
    if (calendar.leavingSubstitutes > 0) note('LEAVING_SUBSTITUTES', { count: calendar.leavingSubstitutes });
    if (absences > 0) note('LEAVING_ABSENCES', { count: absences });
    if (mode === 'DRAFT') note('DRAFT_ROWS_FOLLOW_PUBLISH');
    if (facts !== null && mustAsk(mode, facts) && calendar.takenOver + calendar.becomesOrdinary + calendar.manual > 0) {
      note('DIRECT_ASK', { validFrom: facts.validFrom, validTo: facts.validTo });
    }
    note('ONE_NOTICE_PER_PERSON');

    // The tjänst of the two was read (anställning): the läslogg says so, as the tjänstefördelning's does.
    const read = input.employments.filter((row) => teachers.includes(row.userId)).map((row) => row.userId);
    if (read.length > 0) await recordRead(tx, 'EMPLOYMENT', read, user.channel);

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
        duties: duties.filter((duty) => duty.selected && duty.action !== 'ENDED').length,
        shifts: shifts.filter((shift) => shift.selected && shift.action !== 'ENDED').length,
        classes: classes.filter((row) => row.selected).length,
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
function chosen(ids: readonly string[] | undefined, own: readonly string[], kind: string): Set<string> {
  if (ids === undefined) return new Set(own);
  const known = new Set(own);
  if (ids.some((id) => !known.has(id))) {
    throw new BadRequestException({ message: 'Valet nämner något som inte är den lärarens.', code: TEACHER_HANDOVER_SELECTION_UNKNOWN, params: { kind } });
  }
  return new Set(ids);
}

/** A stretch's target says when the tjänst changes: a reader who may not see that gets the figure from the date without it (hr-visibility.ts). */
function hideFromDate(figure: LoadFigure, input: Parameters<typeof loadFigureOf>[0], userId: string, showsPeriods: boolean): LoadFigure {
  if (showsPeriods) return figure;
  const employment = input.employments.find((row) => row.userId === userId);
  return employment && (employment.periods ?? []).length > 0 ? { ...figure, target: null } : figure;
}

function shiftHit(shift: { dayOfWeek: number; startTime: Date; endTime: Date; area: { name: string } }): HandoverConflict {
  return { kind: 'SUPERVISION', areaName: shift.area.name, dayOfWeek: shift.dayOfWeek, startTime: clock(shift.startTime), endTime: clock(shift.endTime) };
}
