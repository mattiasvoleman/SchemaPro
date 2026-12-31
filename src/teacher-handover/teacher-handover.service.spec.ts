import { BadRequestException, NotFoundException } from '@nestjs/common';
import { strykerSize } from '../../test/utils/stryker-bound';
import { recordRead } from '../access-log/access-log';
import * as lessonJudge from '../calendar/lesson-judge';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import type { MasterLessonsService } from '../calendar/master-lessons.service';
import { schoolTimezone } from '../cover/cover-context';
import type { PrismaService } from '../database/prisma.service';
import type { ScopeVersion } from '../staffing/assignment-scope';
import { mustAsk, readDirectReachFacts } from '../publication/direct-reach';
import { publishModeOf } from '../publication/publish-mode';
import { keptOffRows } from '../cover/cover-decisions';
import type { PersonDay } from '../cover/cover-rules';
import { readTeacherDays } from '../exams/exam-reads';
import { loadGroupFacts, memberHomes } from '../publication/activity-replacements';
import { readScopeVersions, withScopeAssessments } from '../staffing/assignment-scope-reader';
import { readLoadInput } from '../staffing/load-input';
import { readCheckPolicy } from '../staffing/staffing-enforcement';
import { DEFAULT_LOAD_POLICY, type LoadInput, type LoadRequirement } from '../staffing/teacher-load';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import type { HandoverPreviewDto } from './dto/handover-preview.dto';
import { rowsAwaitingPublication } from './teacher-handover.published';
import { TeacherHandoverService } from './teacher-handover.service';

jest.mock('../access-log/access-log', () => ({ recordRead: jest.fn() }));
jest.mock('../cover/cover-context', () => ({ ...jest.requireActual('../cover/cover-context'), schoolTimezone: jest.fn() }));
jest.mock('../publication/direct-reach', () => ({ readDirectReachFacts: jest.fn(), mustAsk: jest.fn() }));
jest.mock('../publication/publish-mode', () => ({ publishModeOf: jest.fn() }));
jest.mock('../exams/exam-reads', () => ({ ...jest.requireActual('../exams/exam-reads'), readTeacherDays: jest.fn() }));
jest.mock('../publication/activity-replacements', () => ({ ...jest.requireActual('../publication/activity-replacements'), loadGroupFacts: jest.fn(), memberHomes: jest.fn() }));
jest.mock('../cover/cover-decisions', () => ({ ...jest.requireActual('../cover/cover-decisions'), keptOffRows: jest.fn() }));
jest.mock('./teacher-handover.published', () => ({ rowsAwaitingPublication: jest.fn() }));
jest.mock('../staffing/assignment-scope-reader', () => ({ readScopeVersions: jest.fn(), withScopeAssessments: jest.fn(async (_tx: unknown, input: unknown) => input) }));
jest.mock('../staffing/load-input', () => ({ readLoadInput: jest.fn() }));
jest.mock('../staffing/staffing-enforcement', () => ({ readCheckPolicy: jest.fn(), batchedQualificationSource: jest.fn(() => ({})), lessonQualificationFindings: jest.fn(async () => []) }));
jest.mock('../year-rollover/projected-rosters', () => ({ rostersOfYear: jest.fn() }));
jest.mock('../optimization/other-school-holds', () => ({ readOtherSchoolHolds: jest.fn(async () => ({ holds: [] })) }));

const FROM = '00000000-0000-4000-8000-000000000001';
const TO = '00000000-0000-4000-8000-000000000002';
const OTHER = '00000000-0000-4000-8000-000000000003';
const YEAR = '00000000-0000-4000-8000-000000000010';

const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

/** The successor's days as Skolans dag reads them (exam-reads.ts): free, but for the dates named. */
const successorDays = (byDate: Record<string, Partial<PersonDay>> = {}) =>
  jest.mocked(readTeacherDays).mockImplementation(
    async (_tx, _school, _ids, dates) =>
      new Map(
        dates.map((date) => [
          date,
          new Map<string, PersonDay>([
            [
              TO,
              {
                userId: TO,
                isActiveTeacher: true,
                lessons: [],
                closures: [],
                preferredFree: [],
                bookings: [],
                absences: [],
                lunch: null,
                minDailyRestMinutes: null,
                dailyCapMinutes: null,
                maxConsecutiveTeachingMinutes: null,
                consecutiveBreakMinutes: null,
                maxTeachingDaysPerWeek: null,
                weekTeachingDates: [],
                preferredFreeDay: null,
                supervision: [],
                pool: { member: false, hasEmployment: false, windows: [] },
                ...byDate[date],
              },
            ],
          ]),
        ]),
      ),
  );
const between = (from: string, to: string) => ({ start: instant(from).getTime(), end: instant(to).getTime() });
const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);
const instant = (value: string): Date => new Date(`${value}Z`);

const requirement = (id: string, group: string, subject: string, over: Partial<LoadRequirement> = {}): LoadRequirement => ({
  id,
  subjectId: `subject-${subject}`,
  subjectName: subject,
  studentGroupId: `group-${group}`,
  groupName: group,
  teacherId: FROM,
  coTeacherId: null,
  lessonsPerWeek: 3,
  minutesPerLesson: 60,
  teacherLoadPercent: 100,
  coTeacherLoadPercent: 100,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  gradeSpan: { min: 7, max: 7 },
  ...over,
});

const loadInput = (): LoadInput => ({
  year: { startDate: '2026-08-17', endDate: '2027-06-11' },
  policy: { ...DEFAULT_LOAD_POLICY, fullTimeTeachingMinutesPerWeek: 600 },
  employments: [
    { userId: TO, employmentPercent: 100, reductionPercent: 0, contractKind: 'FERIE', teachingTargetMinutesPerWeek: 120, signature: 'TO' },
  ],
  requirements: [
    requirement('r1', '7A', 'Matematik'),
    requirement('r2', '7B', 'NO', { teacherId: OTHER, coTeacherId: FROM }),
    requirement('r3', '7C', 'Bild', { endDate: '2026-12-18' }),
    requirement('r4', '8A', 'Matematik', { teacherId: TO }),
  ],
  qualifications: [],
  closures: [],
  duties: [],
  inactiveUserIds: [],
});

const master = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  teacherId: FROM,
  coTeacherId: null,
  studentGroupId: 'group-7A',
  subjectId: 'subject-Matematik',
  dayOfWeek: 1,
  startTime: time('08:00'),
  endTime: time('09:00'),
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: false,
  isParked: false,
  fromPlacement: false,
  isGenerated: false,
  roomId: null,
  participants: [],
  subject: { name: 'Matematik' },
  studentGroup: { name: '7A', gradeLevel: 7 },
  extraGroups: [],
  ...over,
});

const successorLesson = master('l5', { teacherId: TO, studentGroupId: 'group-8A', studentGroup: { name: '8A', gradeLevel: 8 }, startTime: time('15:00'), endTime: time('16:00') });

const row = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  date: day('2027-01-18'),
  startsAt: instant('2027-01-18T07:00:00'),
  endsAt: instant('2027-01-18T08:00:00'),
  status: 'SCHEDULED',
  subjectId: 'subject-Matematik',
  studentGroupId: 'group-7A',
  masterLessonId: 'l1',
  teachers: [{ teacherId: FROM, role: 'LEAD' }],
  _count: { attendanceRecords: 0 },
  ...over,
});

interface World {
  users: unknown[];
  year: unknown;
  lessons: unknown[];
  rows: unknown[];
  /** The dated rows the successor is on, and their absences. */
  successorRows: unknown[];
  successorAbsences: unknown[];
  absences: number;
}

function world(): World {
  return {
    users: [
      { id: FROM, role: 'TEACHER', teaches: false, isActive: true, deactivatedAt: null, firstName: 'Fia', lastName: 'Före' },
      { id: TO, role: 'TEACHER', teaches: false, isActive: true, deactivatedAt: null, firstName: 'Teo', lastName: 'Ting' },
    ],
    year: { id: YEAR, startDate: day('2026-08-17'), endDate: day('2027-06-11') },
    lessons: [
      master('l1'),
      master('l2', { teacherId: OTHER, coTeacherId: FROM, studentGroupId: 'group-7B', subjectId: 'subject-NO', subject: { name: 'NO' }, studentGroup: { name: '7B', gradeLevel: 7 }, dayOfWeek: 2 }),
      master('l3', { isParked: true, fromPlacement: true }),
      master('l4', { endDate: day('2026-12-18'), dayOfWeek: 3 }),
      successorLesson,
    ],
    rows: [
      row(),
      row({ startsAt: instant('2020-01-13T07:00:00') }),
      row({ _count: { attendanceRecords: 2 } }),
      row({ teachers: [{ teacherId: TO, role: 'SUBSTITUTE' }] }),
      row({ teachers: [{ teacherId: OTHER, role: 'SUBSTITUTE' }] }),
      row({ masterLessonId: null }),
      row({ masterLessonId: null, teachers: [{ teacherId: FROM, role: 'SUBSTITUTE' }] }),
      row({ masterLessonId: 'l99', teachers: [{ teacherId: OTHER, role: 'LEAD' }] }),
    ],
    successorRows: [],
    successorAbsences: [],
    absences: 1,
  };
}

function txOf(data: World) {
  return {
    academicYear: { findUnique: jest.fn(async () => data.year) },
    user: { findMany: jest.fn(async () => data.users) },
    teachingRequirement: {
      findMany: jest.fn(async () => [
        { id: 'r1', studentGroupId: 'group-7A', subjectId: 'subject-Matematik', block: { name: 'Språkblock', _count: { requirements: 2 } } },
        { id: 'r2', studentGroupId: 'group-7B', subjectId: 'subject-NO', block: null },
      ]),
    },
    teachingRequirementPlacement: { findMany: jest.fn(async () => [{ requirementId: 'r1' }]) },
    teacherDuty: {
      findMany: jest.fn(async () => [
        {
          id: 'd1',
          userId: FROM,
          kind: 'MENTORSKAP',
          label: 'Mentor 7A',
          minutesPerWeek: 60,
          countsAsTeaching: true,
          validFrom: null,
          validTo: null,
          slots: [{ availabilityConstraint: { dayOfWeek: 1, startTime: time('15:30'), endTime: time('16:00') } }],
        },
        { id: 'd2', userId: FROM, kind: 'OTHER', label: 'Slut', minutesPerWeek: 30, countsAsTeaching: false, validFrom: null, validTo: day('2026-12-18'), slots: [] },
        {
          id: 'd3',
          userId: TO,
          kind: 'OTHER',
          label: 'Egen',
          minutesPerWeek: 30,
          countsAsTeaching: false,
          validFrom: null,
          validTo: null,
          slots: [{ availabilityConstraint: { dayOfWeek: 1, startTime: time('15:45'), endTime: time('16:15') } }],
        },
      ]),
    },
    supervisionCover: { findMany: jest.fn(async () => []) },
    supervisionShift: {
      findMany: jest.fn(async () => [
        { id: 's1', userId: FROM, dayOfWeek: 1, startTime: time('15:45'), endTime: time('16:05'), validFrom: null, validTo: null, area: { name: 'Gården', countsAsTeaching: true } },
        { id: 's2', userId: TO, dayOfWeek: 2, startTime: time('08:30'), endTime: time('08:50'), validFrom: null, validTo: null, area: { name: 'Matsalen', countsAsTeaching: false } },
        { id: 's3', userId: TO, dayOfWeek: 1, startTime: time('15:55'), endTime: time('16:10'), validFrom: day('2027-02-01'), validTo: null, area: { name: 'Kapprummet', countsAsTeaching: false } },
      ]),
    },
    classTeacherAppointment: {
      findMany: jest.fn(async () => [
        { userId: FROM, studentGroupId: 'group-7A' },
        { userId: TO, studentGroupId: 'group-7A' },
        { userId: FROM, studentGroupId: 'group-7B' },
      ]),
    },
    studentGroup: { findMany: jest.fn(async () => [{ id: 'group-7A', name: '7A' }, { id: 'group-7B', name: '7B' }, { id: 'group-8A', name: '8A' }]) },
    subject: { findMany: jest.fn(async () => [{ id: 'subject-Matematik', name: 'Matematik' }, { id: 'subject-NO', name: 'NO' }]) },
    examGroup: { findMany: jest.fn(async () => []) },
    examInvigilator: {
      findMany: jest.fn(async () => [
        { teacherId: FROM, examId: 'e1', sitting: { bookingId: null, exam: { name: 'Prov 1', windowFrom: day('2027-03-01'), windowTo: day('2027-03-05') } } },
        { teacherId: TO, examId: 'e1', sitting: { bookingId: null, exam: { name: 'Prov 1', windowFrom: day('2027-03-01'), windowTo: day('2027-03-05') } } },
      ]),
    },
    masterLesson: {
      findMany: jest.fn(async (args: { where: { id?: unknown } }) => (args.where.id ? [successorLesson] : data.lessons)),
    },
    schoolBreak: { findMany: jest.fn(async () => [{ startDate: day('2027-02-22'), endDate: day('2027-02-26'), minGradeLevel: null, maxGradeLevel: null }]) },
    calendarLesson: { findMany: jest.fn(async (args: { where: { status?: unknown } }) => (args.where.status ? data.successorRows : data.rows)) },
    teacherAbsence: { count: jest.fn(async () => data.absences), findMany: jest.fn(async () => data.successorAbsences) },
    availabilityConstraint: { findMany: jest.fn(async () => []) },
    roomBooking: { findMany: jest.fn(async () => []) },
    classTeacherChange: { findMany: jest.fn(async () => []) },
    personProtection: { findMany: jest.fn(async () => []) },
  };
}

const admin = { role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', schoolId: 'school', userId: OTHER, channel: 'WEB' } as unknown as AuthenticatedUser;

const findConflicts = jest.fn();
const walksAfterTeacherChange = jest.fn();

function service(data: World = world()) {
  const tx = txOf(data);
  const prisma = { withRls: jest.fn(async (_user: unknown, fn: (tx: unknown) => unknown) => fn(tx)) } as unknown as PrismaService;
  return { tx, service: new TeacherHandoverService(prisma, { findConflicts, readWholeDay: jest.fn(async () => []), walksAfterTeacherChange } as unknown as MasterLessonsService) };
}

const dto = (over: Partial<HandoverPreviewDto> = {}): HandoverPreviewDto => ({ academicYearId: YEAR, fromTeacherId: FROM, toTeacherId: TO, fromDate: '2027-01-11', ...over });

beforeEach(() => {
  jest.clearAllMocks();
  walksAfterTeacherChange.mockResolvedValue([]);
  findConflicts.mockImplementation(async (_tx: unknown, _basis: unknown, lesson: { id: string }) =>
    lesson.id === 'l1'
      ? [
          { kind: 'TEACHER', message: 'The teacher is busy', masterLessonId: 'l5' },
          { kind: 'TEACHER', message: 'The teacher cannot move in time', masterLessonId: 'l5', corridorMinutes: 10 },
          { kind: 'TEACHER', message: 'The teacher is busy' },
          { kind: 'ROOM', message: 'Room busy', masterLessonId: 'l5' },
          { kind: 'AVAILABILITY', message: 'The teacher is unavailable' },
          { kind: 'AVAILABILITY', message: 'The group is unavailable' },
        ]
      : [],
  );
  jest.mocked(readLoadInput).mockResolvedValue({ year: {}, input: loadInput() } as unknown as Awaited<ReturnType<typeof readLoadInput>>);
  jest.mocked(readCheckPolicy).mockImplementation(async (_tx, _school, showsPeriods) => ({
    qualificationMode: 'WARN',
    overAllocationMode: 'WARN',
    overAllocationTolerancePercent: 0,
    fullTimeTeachingMinutesPerWeek: 600,
    assignmentScopeMode: 'WARN',
    unstaffedGeneration: 'ALLOW',
    showsPeriods,
  }));
  jest.mocked(readScopeVersions).mockResolvedValue([]);
  jest.mocked(rostersOfYear).mockResolvedValue({} as never);
  jest.mocked(schoolTimezone).mockResolvedValue('Europe/Stockholm');
  jest.mocked(publishModeOf).mockResolvedValue('DIRECT' as never);
  successorDays();
  jest.mocked(loadGroupFacts).mockResolvedValue([]);
  jest.mocked(memberHomes).mockResolvedValue(new Map());
  jest.mocked(keptOffRows).mockResolvedValue(new Map());
  jest.mocked(rowsAwaitingPublication).mockResolvedValue(new Set());
  jest.mocked(readDirectReachFacts).mockResolvedValue({ validFrom: '2026-08-17', validTo: '2027-06-11' } as never);
  jest.mocked(mustAsk).mockReturnValue(true);
});

describe('pröva en överlämning', () => {
  it('lists everything that goes along, from the date', async () => {
    const { service: handover } = service();
    const preview = await handover.preview(dto(), admin);

    expect(preview).toMatchObject({ academicYearId: YEAR, fromDate: '2027-01-11', mode: 'DIRECT', canRun: true, fromTeacher: { firstName: 'Fia' }, toTeacher: { firstName: 'Teo' } });
    expect(preview.posts.map((post) => [post.requirementId, post.roles, post.status, post.placements, post.minutesPerWeek])).toEqual([
      ['r1', ['LEAD'], 'GOES', 1, 180],
      ['r2', ['CO_TEACHER'], 'GOES', 0, 180],
      ['r3', ['LEAD'], 'ENDED', 0, 180],
    ]);
    expect(preview.lessons.map((lesson) => [lesson.lessonId, lesson.status, lesson.cut, lesson.cutFrom])).toEqual([
      ['l1', 'CLASH', 'AT_WEEK', '2027-01-11'],
      ['l2', 'CLASH', 'AT_WEEK', '2027-01-11'],
      ['l3', 'GOES', null, null],
      ['l4', 'ENDED', null, null],
    ]);
    expect(preview.lessons[0]).toMatchObject({ roles: ['LEAD'], blockName: 'Språkblock', selected: true });
    expect(preview.lessons[1]).toMatchObject({ roles: ['CO_TEACHER'], blockName: null });
    // The clash rule's answers about the teacher, and nothing about rooms or groups.
    expect(preview.lessons[0]!.conflicts).toEqual([
      { kind: 'LESSON', subjectName: 'Matematik', groupName: '8A', dayOfWeek: 1, startTime: '15:00', endTime: '16:00', recurrence: 'ALL_WEEKS', startDate: null, endDate: null },
      { kind: 'CHANGEOVER', minutes: 10, subjectName: 'Matematik', groupName: '8A', dayOfWeek: 1, startTime: '15:00', endTime: '16:00', recurrence: 'ALL_WEEKS', startDate: null, endDate: null },
      { kind: 'LESSON' },
      { kind: 'UNAVAILABLE' },
    ]);
    // The successor's own pass at the lesson's time, which the clash rule does not read.
    expect(preview.lessons[1]!.conflicts).toEqual([{ kind: 'SUPERVISION', areaName: 'Matsalen', dayOfWeek: 2, startTime: '08:30', endTime: '08:50', startDate: null, endDate: null }]);
    // The successor was asked as the teacher over the weeks from the date, without the co-teacher, the room or the pupils.
    expect(findConflicts.mock.calls[0]![3]).toMatchObject({ teacherId: TO, coTeacherId: null, roomId: null, startDate: day('2027-01-11') });
    // What the run would write beside the lessons: the pass meets one of the successor's, the date is ahead so no class is ticked, and they already watch the exam.
    expect(preview.summary).toEqual({ posts: 2, lessons: 3, lessonsClashing: 2, lessonsGoing: 1, duties: 1, shifts: 0, classes: 0, exams: 0 });
  });

  it('says which duties, passes, classes and exams go along, and what stands in their way', async () => {
    const { service: handover } = service();
    const preview = await handover.preview(dto(), admin);

    expect(preview.duties.map((duty) => [duty.dutyId, duty.action, duty.selected])).toEqual([
      ['d1', 'SPLIT', true],
      ['d2', 'ENDED', true],
    ]);
    // Mentor's slot Monday 15:30 meets the successor's lesson at 15:00–16:00, their pass from February and the time of their own uppdrag.
    expect(preview.duties[0]!.conflicts).toEqual([
      { kind: 'LESSON', subjectName: 'Matematik', groupName: '8A', dayOfWeek: 1, startTime: '15:00', endTime: '16:00' },
      { kind: 'SUPERVISION', areaName: 'Kapprummet', dayOfWeek: 1, startTime: '15:55', endTime: '16:10' },
      { kind: 'DUTY', label: 'Egen', dayOfWeek: 1, startTime: '15:45', endTime: '16:15' },
    ]);
    expect(preview.shifts).toHaveLength(1);
    expect(preview.shifts[0]!.conflicts).toEqual([
      { kind: 'LESSON', subjectName: 'Matematik', groupName: '8A', dayOfWeek: 1, startTime: '15:00', endTime: '16:00' },
      { kind: 'SUPERVISION', areaName: 'Kapprummet', dayOfWeek: 1, startTime: '15:55', endTime: '16:10' },
    ]);
    expect(preview.classes.map((entry) => [entry.groupName, entry.successorAlready])).toEqual([
      ['7A', true],
      ['7B', false],
    ]);
    expect(preview.exams).toEqual([
      { examId: 'e1', name: 'Prov 1', windowFrom: '2027-03-01', windowTo: '2027-03-05', date: null, successorAlready: true, selected: true, status: 'LEFT', blocked: 'SUCCESSOR_ALREADY', conflicts: [] },
    ]);
  });

  // PostgreSQL answers in any order: probe-overlamning-uppdrag (ou-a) fell in CI with 7B before 7A.
  it('says the classes and an uppdrag’s times in their own order, whatever order the database answers in', async () => {
    const { tx, service: handover } = service();
    const names = ['10A', '9B', '9A'];
    tx.classTeacherAppointment.findMany.mockResolvedValue(names.map((name) => ({ userId: FROM, studentGroupId: `group-${name}` })));
    tx.studentGroup.findMany.mockResolvedValue(names.map((name) => ({ id: `group-${name}`, name })));
    const duties = await tx.teacherDuty.findMany();
    const at = (dayOfWeek: number, start: string) => ({ availabilityConstraint: { dayOfWeek, startTime: time(start), endTime: time('17:00') } });
    duties[0]!.slots = [at(3, '08:00'), at(1, '15:30'), at(1, '08:00')];
    tx.teacherDuty.findMany.mockResolvedValue(duties);

    const preview = await handover.preview(dto(), admin);

    expect(preview.classes.map((entry) => entry.groupName)).toEqual(['9A', '9B', '10A']);
    expect(preview.duties[0]!.times.map((slot) => `${slot.dayOfWeek} ${slot.startTime}`)).toEqual(['1 08:00', '1 15:30', '3 08:00']);
  });

  it('counts no dated row of a lesson that clashes and stays', async () => {
    const { service: handover } = service();
    const preview = await handover.preview(dto(), admin);
    // Six rows are of the lesson that clashes; the two of no lesson are hand-made and a substitute; the one of another teacher's lesson stays.
    expect(preview.calendar).toEqual({ takenOver: 0, becomesOrdinary: 0, otherSubstitute: 0, passed: 0, passedWithAttendance: 0, manual: 1, leavingSubstitutes: 1, cancelled: 0, clashing: 5, busy: 0, staying: 1, busyRows: [] });
  });

  it('counts the dated lessons: the vikarie who becomes ordinary, the one who stays, the passed and the hand-made', async () => {
    findConflicts.mockResolvedValue([]);
    const { service: handover } = service();
    const preview = await handover.preview(dto(), admin);
    expect(preview.calendar).toEqual({ takenOver: 1, becomesOrdinary: 1, otherSubstitute: 1, passed: 2, passedWithAttendance: 1, manual: 1, leavingSubstitutes: 1, cancelled: 0, clashing: 0, busy: 0, staying: 1, busyRows: [] });
  });

  it('notes what the school should know', async () => {
    const { service: handover } = service();
    const preview = await handover.preview(dto(), admin);
    expect(preview.notes.map((note) => note.code)).toEqual([
      'PLANNED_LOAD_WHOLE_YEAR',
      'CUT_LESSONS_KEPT',
      'PLACED_LESSONS',
      'BLOCK_LESSONS',
      'PARKED_LESSONS',
      'MANUAL_ROWS',
      'LEAVING_SUBSTITUTES',
      'LEAVING_ABSENCES',
      'DIRECT_ASK',
      'ONE_NOTICE_PER_PERSON',
    ]);
  });

  it('says both of the successor’s figures and records that the tjänst was read', async () => {
    const { service: handover, tx } = service();
    const preview = await handover.preview(dto(), admin);
    expect(preview.load.periodsHidden).toBe(false);
    // As it stands the successor has one post, 180 minutes against 120; after the handover three.
    expect(preview.load.successor.before).toMatchObject({ minutes: 180, target: 120 });
    expect(preview.load.successor.year).toMatchObject({ target: 120, status: 'OVER' });
    expect(preview.load.successor.year.minutes).toBeGreaterThan(preview.load.successor.before.minutes);
    expect(preview.load.leaving.year.minutes).toBeLessThan(preview.load.leaving.before.minutes);
    expect(preview.load.successor.fromDate).toMatchObject({ target: 120, status: 'OVER' });
    expect(preview.load.yearFindings.map((finding) => finding.code)).toContain('STAFF_TEACHER_OVER_TARGET');
    expect(preview.load.fromDateFindings.map((finding) => finding.code)).toContain('STAFF_TEACHER_OVER_TARGET');
    expect(recordRead).toHaveBeenCalledWith(tx, 'EMPLOYMENT', [TO], 'WEB');
    expect(recordRead).toHaveBeenCalledWith(tx, 'STAFF_ABSENCES', [FROM], 'WEB');
  });

  it('cannot run when a refusing finding stands from the date, and records no read without a tjänst', async () => {
    jest.mocked(readCheckPolicy).mockResolvedValue({ qualificationMode: 'OFF', overAllocationMode: 'REFUSE', overAllocationTolerancePercent: 0, fullTimeTeachingMinutesPerWeek: 600, assignmentScopeMode: 'OFF', unstaffedGeneration: 'ALLOW', showsPeriods: true });
    const { service: handover } = service();
    expect((await handover.preview(dto(), admin)).canRun).toBe(false);
    expect(readScopeVersions).not.toHaveBeenCalled();

    jest.mocked(readLoadInput).mockResolvedValue({ year: {}, input: { ...loadInput(), employments: [] } } as never);
    jest.mocked(recordRead).mockClear();
    await handover.preview(dto(), admin);
    expect(recordRead).not.toHaveBeenCalledWith(expect.anything(), 'EMPLOYMENT', expect.anything(), expect.anything());
  });

  it('takes only the chosen posts’ lessons, and a lesson of no post only when all that is left is chosen', async () => {
    const data = world();
    data.lessons.push(master('l6', { studentGroupId: 'group-9A', studentGroup: { name: '9A', gradeLevel: 9 }, dayOfWeek: 4 }));
    const { service: handover } = service(data);
    const part = await handover.preview(dto({ requirementIds: ['r2'] }), admin);
    expect(part.lessons.filter((lesson) => lesson.selected).map((lesson) => lesson.lessonId)).toEqual(['l2']);
    expect(part.posts.filter((post) => post.selected).map((post) => post.requirementId)).toEqual(['r2']);
    expect(part.calendar.manual).toBe(0);

    const rest = await handover.preview(dto({ requirementIds: ['r1', 'r2', 'r3'] }), admin);
    expect(rest.lessons.filter((lesson) => lesson.selected).map((lesson) => lesson.lessonId)).toEqual(['l1', 'l2', 'l3', 'l4', 'l6']);
  });

  it('moves nothing when nothing is chosen', async () => {
    const { service: handover } = service();
    const preview = await handover.preview(dto({ requirementIds: [], dutyIds: [], supervisionShiftIds: [], classGroupIds: [], examIds: [] }), admin);
    expect(preview.summary).toEqual({ posts: 0, lessons: 0, lessonsClashing: 0, lessonsGoing: 0, duties: 0, shifts: 0, classes: 0, exams: 0 });
    expect(findConflicts).not.toHaveBeenCalled();
    expect(preview.notes.map((note) => note.code)).not.toContain('PLANNED_LOAD_WHOLE_YEAR');
  });

  it('judges a date before the year from its first day, and a draft school’s rows follow publication', async () => {
    jest.mocked(publishModeOf).mockResolvedValue('DRAFT' as never);
    jest.mocked(mustAsk).mockReturnValue(false);
    const { service: handover } = service();
    const preview = await handover.preview(dto({ fromDate: '2026-08-01' }), admin);
    expect(preview.fromDate).toBe('2026-08-17');
    expect(preview.lessons[0]).toMatchObject({ cut: 'WHOLE', cutFrom: null });
    expect(preview.notes.map((note) => note.code)).toEqual(expect.arrayContaining(['DATE_BEFORE_YEAR', 'DATE_IN_PAST', 'DRAFT_ROWS_FOLLOW_PUBLISH']));
    expect(preview.notes.map((note) => note.code)).not.toContain('DIRECT_ASK');
    expect(preview.lessons.find((lesson) => lesson.lessonId === 'l3')).toMatchObject({ successorAlreadyOn: false });
  });

  it('says where the successor is already on a lesson', async () => {
    const data = world();
    data.lessons[0] = master('l1', { coTeacherId: TO });
    const { service: handover } = service(data);
    const preview = await handover.preview(dto(), admin);
    expect(preview.lessons[0]).toMatchObject({ successorAlreadyOn: true });
    expect(preview.notes.map((note) => note.code)).toContain('SUCCESSOR_ALREADY_ON');
  });

  it('keeps the periods of a tjänst from a reader without HR-läs', async () => {
    jest.mocked(readLoadInput).mockResolvedValue({
      year: {},
      input: {
        ...loadInput(),
        employments: [
          {
            userId: TO,
            employmentPercent: 100,
            reductionPercent: 0,
            contractKind: 'FERIE',
            teachingTargetMinutesPerWeek: 120,
            signature: null,
            periods: [{ validFrom: '2026-08-17', validTo: '2027-01-10', employmentPercent: 50, reductionPercent: 0, teachingTargetMinutesPerWeek: 60 }],
          },
        ],
      },
    } as never);
    const planner = { ...admin, adminProfile: 'SCHEMALAGGARE', hrRead: false } as unknown as AuthenticatedUser;
    const { service: handover } = service();
    const preview = await handover.preview(dto(), planner);
    expect(preview.load.periodsHidden).toBe(true);
    // The figure from the date is the year's, whatever the date: a verdict that changes where a period ends says when it ends.
    expect(preview.load.successor.fromDate).toEqual(preview.load.successor.year);
    const later = await handover.preview(dto({ fromDate: '2027-02-01' }), planner);
    expect(later.load.successor.fromDate).toEqual(preview.load.successor.fromDate);
    expect(later.canRun).toBe(preview.canRun);
  });

  it('refuses a handover that cannot be asked', async () => {
    const { service: handover } = service();
    await expect(handover.preview(dto({ toTeacherId: FROM }), admin)).rejects.toMatchObject({ response: { code: 'TEACHER_HANDOVER_SAME_TEACHER' } });
    await expect(handover.preview(dto({ fromDate: '2027-02-30' }), admin)).rejects.toMatchObject({ response: { code: 'DATE_INVALID' } });
    await expect(handover.preview(dto({ fromDate: '2027-06-12' }), admin)).rejects.toMatchObject({ response: { code: 'TEACHER_HANDOVER_DATE_AFTER_YEAR' } });
    await expect(handover.preview(dto({ requirementIds: ['r4'] }), admin)).rejects.toMatchObject({ response: { code: 'TEACHER_HANDOVER_SELECTION_UNKNOWN' } });
    await expect(handover.preview(dto({ dutyIds: ['d3'] }), admin)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a year or a teacher that is not there, and a successor who is not an active teacher', async () => {
    const noYear = world();
    noYear.year = null;
    await expect(service(noYear).service.preview(dto(), admin)).rejects.toBeInstanceOf(NotFoundException);

    const gone = world();
    gone.users = [gone.users[0]];
    await expect(service(gone).service.preview(dto(), admin)).rejects.toMatchObject({ response: { code: 'TEACHER_NOT_FOUND' } });

    const pupil = world();
    pupil.users = [pupil.users[0], { ...(pupil.users[1] as object), role: 'STUDENT' }];
    await expect(service(pupil).service.preview(dto(), admin)).rejects.toMatchObject({ response: { code: 'TEACHER_HANDOVER_SUCCESSOR_NOT_TEACHER' } });

    jest.mocked(readLoadInput).mockResolvedValue(null);
    await expect(service().service.preview(dto(), admin)).rejects.toMatchObject({ response: { code: 'ACADEMIC_YEAR_NOT_FOUND' } });
  });

  it('refuses a successor who has left, and a teaching administrator as class teacher', async () => {
    const left = world();
    left.users = [left.users[0], { ...(left.users[1] as object), isActive: false }];
    await expect(service(left).service.preview(dto(), admin)).rejects.toMatchObject({ response: { code: 'TEACHER_HANDOVER_SUCCESSOR_NOT_TEACHER' } });

    // An administrator who teaches takes the lessons over, not the classes (Administratör som lärare, beslut 4).
    const teaching = world();
    teaching.users = [teaching.users[0], { ...(teaching.users[1] as object), role: 'SCHOOL_ADMIN', teaches: true }];
    const preview = await service(teaching).service.preview(dto(), admin);
    expect(preview.classes.map((entry) => [entry.groupName, entry.blocked])).toEqual([
      ['7A', 'SUCCESSOR_NOT_CLASS_TEACHER'],
      ['7B', 'SUCCESSOR_NOT_CLASS_TEACHER'],
    ]);
    expect(preview.summary.classes).toBe(0);
    expect(preview.notes).toContainEqual({ code: 'CLASSES_KEPT', params: { count: 2 } });

    const plain = world();
    plain.users = [plain.users[0], { ...(plain.users[1] as object), role: 'SCHOOL_ADMIN', teaches: false }];
    await expect(service(plain).service.preview(dto(), admin)).rejects.toMatchObject({ response: { code: 'TEACHER_HANDOVER_SUCCESSOR_NOT_TEACHER' } });
  });

  it('lets a break of a year’s pupils end only that year’s lessons', async () => {
    const data = world();
    data.lessons = [master('l1'), master('l8', { studentGroupId: 'group-8A', studentGroup: { name: '8A', gradeLevel: 8 }, dayOfWeek: 4 })];
    const { service: handover, tx } = service(data);
    tx.schoolBreak.findMany.mockResolvedValue([{ startDate: day('2027-01-11'), endDate: day('2027-06-11'), minGradeLevel: 7, maxGradeLevel: 7 }] as never);
    const preview = await handover.preview(dto(), admin);
    expect(preview.lessons.map((lesson) => [lesson.lessonId, lesson.status])).toEqual([
      ['l1', 'ENDED'],
      ['l8', 'GOES'],
    ]);
  });

  it('asks the clash rule with the lesson’s own weeks', async () => {
    const data = world();
    data.lessons = [master('l1', { recurrence: 'ODD_WEEKS', endDate: day('2027-04-09') })];
    const { service: handover } = service(data);
    const preview = await handover.preview(dto(), admin);
    expect(findConflicts.mock.calls[0]![3]).toMatchObject({ recurrence: 'ODD_WEEKS', startDate: day('2027-01-11'), endDate: day('2027-04-09') });
    expect(preview.lessons[0]).toMatchObject({ recurrence: 'ODD_WEEKS', endDate: '2027-04-09' });
  });

  it('counts the absences that stand from the date, and asks for the exams whose window is not over', async () => {
    const { service: handover, tx } = service();
    await handover.preview(dto(), admin);
    expect(tx.teacherAbsence.count).toHaveBeenCalledWith({ where: { userId: FROM, status: 'ACTIVE', endsAt: { gte: day('2027-01-11') } } });
    expect(tx.examInvigilator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teacherId: { in: [FROM, TO] }, sitting: { exam: { academicYearId: YEAR, windowTo: { gte: day('2027-01-11') } } } } }),
    );
  });

  it('says a post the database would refuse stays, and the lessons read with the list of lessons chosen', async () => {
    jest.mocked(readLoadInput).mockResolvedValue({
      year: {},
      input: { ...loadInput(), requirements: [requirement('r1', '7A', 'Matematik', { teacherId: OTHER, coTeacherId: FROM, shares: [{ teacherId: TO, lessonsPerWeek: 1, minutesPerLesson: 60 } as never] })] },
    } as never);
    const data = world();
    data.lessons = [master('l1'), master('l9', { studentGroupId: 'group-9A', studentGroup: { name: '9A', gradeLevel: 9 }, dayOfWeek: 4 })];
    const { service: handover } = service(data);
    const none = await handover.preview(dto({ requirementIds: ['r1'], lessonIds: [] }), admin);
    expect(none.posts[0]).toMatchObject({ status: 'ON_POST' });
    expect(none.notes).toContainEqual({ code: 'POST_KEPT_SHARED', params: { group: '7A', subject: 'Matematik' } });
    // l1 is the post's, l9 belongs to none: it is chosen by name.
    expect(none.lessons.map((lesson) => [lesson.lessonId, lesson.postless, lesson.selected])).toEqual([
      ['l1', false, true],
      ['l9', true, false],
    ]);
    // The post stays, so its lesson does: Generera would lay it back from the post.
    expect(none.lessons[0]).toMatchObject({ status: 'ON_POST', conflicts: [] });
    expect(none.summary).toMatchObject({ lessons: 0, lessonsGoing: 0 });
    expect(findConflicts).not.toHaveBeenCalled();
    const named = await handover.preview(dto({ requirementIds: [], lessonIds: ['l9'] }), admin);
    expect(named.lessons.map((lesson) => lesson.selected)).toEqual([false, true]);
  });

  it('does not hold a lesson back for a post that stays and was not chosen', async () => {
    loadOf({
      ...loadInput(),
      requirements: [requirement('r1', '7A', 'Matematik'), requirement('r6', '7B', 'Matematik', { teacherId: OTHER, coTeacherId: FROM, shares: [{ teacherId: TO, lessons: 1, minutes: 60 }] })],
    });
    const data = world();
    data.lessons = [master('l1', { extraGroups: [{ studentGroupId: 'group-7B' }] })];
    const { service: handover } = service(data);
    findConflicts.mockResolvedValue([]);
    const chosen = await handover.preview(dto({ requirementIds: ['r1'] }), admin);
    expect(chosen.posts.map((post) => [post.requirementId, post.status, post.selected])).toEqual([
      ['r1', 'GOES', true],
      ['r6', 'ON_POST', false],
    ]);
    expect(chosen.lessons[0]).toMatchObject({ status: 'GOES', selected: true });
    expect((await handover.preview(dto(), admin)).lessons[0]).toMatchObject({ status: 'ON_POST' });
  });

  it('says a class’s lesson that is held with another class goes along', async () => {
    const data = world();
    data.lessons = [master('l1', { extraGroups: [{ studentGroupId: 'group-7B' }] })];
    const preview = await service(data).service.preview(dto(), admin);
    expect(preview.notes).toContainEqual({ code: 'SHARED_LESSONS', params: { count: 1 } });
  });

  it('holds an uppdrag and a pass against the successor’s own time away, and says a pass with a decision on the board from the date', async () => {
    const { service: handover, tx } = service();
    tx.availabilityConstraint.findMany.mockResolvedValue([
      { dayOfWeek: 1, startTime: time('15:00'), endTime: time('17:00') },
      { dayOfWeek: 2, startTime: time('15:00'), endTime: time('17:00') },
      { dayOfWeek: 1, startTime: time('08:00'), endTime: time('09:00') },
    ] as never);
    tx.supervisionCover.findMany.mockResolvedValue([
      { shiftId: 's1', date: day('2027-01-04') },
      { shiftId: 's1', date: day('2027-01-18') },
    ] as never);
    const preview = await handover.preview(dto(), admin);
    const away = { kind: 'UNAVAILABLE', dayOfWeek: 1, startTime: '15:00', endTime: '17:00' };
    expect(preview.duties[0]!.conflicts).toContainEqual(away);
    expect(preview.shifts[0]!.conflicts.filter((hit) => hit.kind === 'UNAVAILABLE')).toEqual([away]);
    expect(preview.shifts[0]!.conflicts.filter((hit) => hit.kind === 'BOARD_DECISION')).toEqual([{ kind: 'BOARD_DECISION', label: '2027-01-18', dayOfWeek: 1, startTime: '15:45', endTime: '16:05' }]);
    // Their own reservations, never the time of an uppdrag of theirs, which is said as DUTY.
    expect(tx.availabilityConstraint.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: TO, type: 'UNAVAILABLE', date: null, teacherDutySlot: { is: null } }) }));
  });

  it('holds a vakt against the successor’s other vakt, dated lessons and time away at that hour', async () => {
    const data = world();
    const { service: handover, tx } = service(data);
    const sitting = (bookingId: string, name: string) => ({ bookingId, exam: { name, windowFrom: day('2027-03-01'), windowTo: day('2027-03-05') } });
    tx.examInvigilator.findMany.mockResolvedValue([
      { teacherId: FROM, examId: 'e1', sitting: sitting('b1', 'Prov 1') },
      // Held before the date: nothing is asked of it.
      { teacherId: FROM, examId: 'e2', sitting: sitting('b0', 'Prov 2') },
      { teacherId: TO, examId: 'e3', sitting: sitting('b3', 'Prov 3') },
      { teacherId: FROM, examId: 'e4', sitting: sitting('b4', 'Prov 4') },
      { teacherId: TO, examId: 'e4', sitting: sitting('b4', 'Prov 4') },
    ] as never);
    tx.roomBooking.findMany.mockResolvedValue([
      { id: 'b0', startsAt: instant('2026-12-02T09:00:00'), endsAt: instant('2026-12-02T10:00:00') },
      // A Wednesday, 10:00 to 11:00 in Stockholm.
      { id: 'b1', startsAt: instant('2027-03-03T09:00:00'), endsAt: instant('2027-03-03T10:00:00') },
      { id: 'b3', startsAt: instant('2027-03-03T09:30:00'), endsAt: instant('2027-03-03T10:30:00') },
      { id: 'b4', startsAt: instant('2027-03-04T09:00:00'), endsAt: instant('2027-03-04T10:00:00') },
    ] as never);
    successorDays({
      '2027-03-03': {
        lessons: [{ id: 'x1', date: '2027-03-03', ...between('2027-03-03T09:45:00', '2027-03-03T10:45:00'), status: 'SCHEDULED', cancelCause: null, studentGroupId: 'group-8A', subjectId: 'subject-NO', roomId: null }],
        closures: [{ span: between('2027-03-03T09:30:00', '2027-03-03T11:00:00'), kind: 'UNAVAILABLE', label: null }],
      },
    });
    const dated = jest.fn(async (args: { where: { id?: { in: string[] }; status?: { in?: unknown } } }) =>
      args.where.id?.in.includes('x1') ? [{ id: 'x1', subject: { name: 'NO' }, studentGroup: { name: '8A' } }] : args.where.status ? [] : data.rows,
    );
    tx.calendarLesson.findMany = dated as never;
    const preview = await handover.preview(dto(), admin);
    expect(preview.exams.map((exam) => [exam.examId, exam.successorAlready, exam.conflicts])).toEqual([
      // By date: the one held before the handover's is the earliest.
      ['e2', false, []],
      [
        'e1',
        false,
        [
          { kind: 'EXAM', label: 'Prov 3', dayOfWeek: 3, startDate: '2027-03-03', startTime: '10:30', endTime: '11:30' },
          { kind: 'LESSON', subjectName: 'NO', groupName: '8A', dayOfWeek: 3, startDate: '2027-03-03', startTime: '10:45', endTime: '11:45' },
          { kind: 'UNAVAILABLE', dayOfWeek: 3, startDate: '2027-03-03', startTime: '10:30', endTime: '12:00' },
        ],
      ],
      ['e4', true, []],
    ]);
    expect(readTeacherDays).toHaveBeenCalledWith(expect.anything(), expect.any(String), [TO], ['2027-03-03', '2027-03-04'], 'Europe/Stockholm', YEAR);
  });

  it.each<[string, string, string]>([
    ['Direkt, where the run writes it', 'DIRECT', 'LEFT'],
    ['Utkast, where the row waits for the publication', 'DRAFT', 'GOES'],
  ])('asks a vakt of a lesson the run gives the successor: %s', async (_name, mode, status) => {
    findConflicts.mockResolvedValue([]);
    jest.mocked(publishModeOf).mockResolvedValue(mode as never);
    const data = world();
    data.lessons = [master('l1')];
    data.rows = [row({ date: day('2027-03-04'), startsAt: instant('2027-03-04T09:00:00'), endsAt: instant('2027-03-04T10:00:00') })];
    const { service: handover, tx } = service(data);
    tx.examInvigilator.findMany.mockResolvedValue([{ teacherId: FROM, examId: 'e1', sitting: { bookingId: 'b1', exam: { name: 'Prov 1', windowFrom: day('2027-03-01'), windowTo: day('2027-03-05') } } }] as never);
    tx.roomBooking.findMany.mockResolvedValue([{ id: 'b1', startsAt: instant('2027-03-04T09:00:00'), endsAt: instant('2027-03-04T10:00:00') }] as never);
    tx.calendarLesson.findMany = jest.fn(async (args: { where: { id?: { in: string[] }; status?: unknown } }) =>
      args.where.id ? args.where.id.in.map((id) => ({ id, subject: { name: 'Matematik' }, studentGroup: { name: '7A' } })) : args.where.status ? [] : data.rows,
    ) as never;
    const preview = await handover.preview(dto(), admin);
    expect(preview.exams[0]).toMatchObject({ status, conflicts: status === 'GOES' ? [] : [{ kind: 'LESSON', subjectName: 'Matematik', groupName: '7A', dayOfWeek: 4 }] });
  });

  it('counts the dated lessons from the date and no earlier', async () => {
    const { service: handover, tx } = service();
    await handover.preview(dto(), admin);
    expect(tx.calendarLesson.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ date: { gte: day('2027-01-11'), lte: day('2027-06-11') } }) }));
  });

  it('counts a cancelled row for itself, and gives a row to whoever has the lesson on its own date, not on the week the lesson is cut at', async () => {
    findConflicts.mockResolvedValue([]);
    const data = world();
    data.lessons = [master('l1')];
    // Asked from a Wednesday, the Monday lesson is cut at the next week. A lesson moved to that Wednesday is dated on the date: the successor's.
    data.rows = [row({ date: day('2027-01-18') }), row({ date: day('2027-01-25'), status: 'CANCELLED' }), row({ date: day('2027-01-13') })];
    const preview = await service(data).service.preview(dto({ fromDate: '2027-01-13' }), admin);
    expect(preview.lessons[0]).toMatchObject({ cut: 'AT_WEEK', cutFrom: '2027-01-18' });
    expect(preview.calendar).toMatchObject({ takenOver: 2, cancelled: 1, staying: 0 });
  });

  it('takes over a row, moved to the date or later, of a lesson that is over before it', async () => {
    findConflicts.mockResolvedValue([]);
    const data = world();
    data.lessons = [master('l1', { endDate: day('2026-12-18') })];
    data.rows = [row({ date: day('2027-01-18') })];
    const preview = await service(data).service.preview(dto(), admin);
    expect(preview.lessons[0]).toMatchObject({ status: 'ENDED' });
    expect(preview.calendar).toMatchObject({ takenOver: 1, staying: 0 });
  });

  it('takes the lessons given by hand when the leaving teacher has no post left and no list is sent', async () => {
    jest.mocked(readLoadInput).mockResolvedValue({ year: {}, input: { ...loadInput(), requirements: [] } } as never);
    const { service: handover } = service();
    expect((await handover.preview(dto(), admin)).lessons.map((lesson) => lesson.selected)).toEqual([true, true, true, true]);
    expect((await handover.preview(dto({ requirementIds: [] }), admin)).lessons.map((lesson) => lesson.selected)).toEqual([false, false, false, false]);
  });

  it('holds a vakt against the successor’s time away also when the leaving teacher has no uppdrag and no pass', async () => {
    const { service: handover, tx } = service();
    tx.teacherDuty.findMany.mockResolvedValue([]);
    tx.supervisionShift.findMany.mockResolvedValue([]);
    tx.examInvigilator.findMany.mockResolvedValue([{ teacherId: FROM, examId: 'e1', sitting: { bookingId: 'b1', exam: { name: 'Prov 1', windowFrom: day('2027-03-01'), windowTo: day('2027-03-05') } } }] as never);
    tx.roomBooking.findMany.mockResolvedValue([{ id: 'b1', startsAt: instant('2027-03-04T09:00:00'), endsAt: instant('2027-03-04T10:00:00') }] as never);
    successorDays({ '2027-03-04': { closures: [{ span: between('2027-03-04T09:00:00', '2027-03-04T11:00:00'), kind: 'UNAVAILABLE', label: null }] } });
    const preview = await handover.preview(dto(), admin);
    expect(preview.exams).toMatchObject([{ examId: 'e1', status: 'LEFT', blocked: 'SUCCESSOR_BUSY', conflicts: [{ kind: 'UNAVAILABLE', dayOfWeek: 4 }] }]);
    expect(preview.summary.exams).toBe(0);
  });

  it('asks nothing of a vakt the successor already holds', async () => {
    const { service: handover, tx } = service();
    const sitting = { bookingId: 'b4', exam: { name: 'Prov 4', windowFrom: day('2027-03-01'), windowTo: day('2027-03-05') } };
    tx.examInvigilator.findMany.mockResolvedValue([
      { teacherId: FROM, examId: 'e4', sitting },
      { teacherId: TO, examId: 'e4', sitting },
    ] as never);
    tx.roomBooking.findMany.mockResolvedValue([{ id: 'b4', startsAt: instant('2027-03-04T09:00:00'), endsAt: instant('2027-03-04T10:00:00') }] as never);
    successorDays({ '2027-03-04': { closures: [{ span: between('2027-03-04T09:00:00', '2027-03-04T11:00:00'), kind: 'UNAVAILABLE', label: null }] } });
    expect((await handover.preview(dto(), admin)).exams).toMatchObject([{ examId: 'e4', successorAlready: true, conflicts: [] }]);
  });

  it('tells the break a class would lose on paper when a lesson of Generera’s becomes the school’s own', async () => {
    findConflicts.mockResolvedValue([]);
    const lunch = jest.spyOn(lessonJudge, 'lunchRefusalOf').mockResolvedValue({ refusal: { reason: 'LUNCH', params: { className: '7A', day: 1, minutes: 30 } }, taken: null });
    const data = world();
    data.lessons = [master('l1', { isGenerated: true })];
    const preview = await service(data).service.preview(dto(), admin);
    expect(preview.lessons[0]).toMatchObject({ status: 'GOES' });
    expect(preview.notes).toContainEqual({ code: 'LUNCH_BREAK_TAKEN', params: { className: '7A', day: 1, minutes: 30 } });
    lunch.mockRestore();
  });

  it('charges a deactivated leaver’s passes only until they left', async () => {
    const data = world();
    data.users = [{ ...(data.users[0] as object), isActive: false, deactivatedAt: instant('2026-12-01T10:00:00') }, data.users[1]];
    const { service: handover } = service(data);
    await expect(handover.preview(dto(), admin)).resolves.toMatchObject({ canRun: true });
  });
});

/** 3 § p. 2 of SFS 2026:1487, årskurs 7–9: 500–600 hours of teaching a year, taken to hold for the spec's year. */
const SCOPE: ScopeVersion = {
  code: 'SFS_2026_1487',
  sfs: 'SFS 2026:1487',
  title: 'Förordningen om undervisningsuppdragets omfattning',
  validFrom: '2020-01-01',
  validTo: null,
  source: '',
  bands: [{ schoolForm: 'GRUNDSKOLA', gradeNumbering: 'NIOARIG', gradeFrom: 7, gradeTo: 9, teachingHoursLow: 500, teachingHoursHigh: 600, planningFloorPercent: 100, teachingSection: '3 § p. 2', planningSection: '4 § p. 1', note: null }],
};

type PolicyOver = Partial<Awaited<ReturnType<typeof readCheckPolicy>>>;

const policyOf = (over: PolicyOver): void => {
  jest.mocked(readCheckPolicy).mockImplementation(async (_tx, _school, showsPeriods) => ({
    qualificationMode: 'OFF',
    overAllocationMode: 'OFF',
    overAllocationTolerancePercent: 0,
    fullTimeTeachingMinutesPerWeek: 600,
    assignmentScopeMode: 'OFF',
    unstaffedGeneration: 'ALLOW',
    showsPeriods,
    ...over,
  }));
};

const loadOf = (input: LoadInput): void => {
  jest.mocked(readLoadInput).mockResolvedValue({ year: {}, input } as unknown as Awaited<ReturnType<typeof readLoadInput>>);
};

const planner = { ...admin, adminProfile: 'SCHEMALAGGARE', hrRead: false } as unknown as AuthenticatedUser;

/** The days on which a post, an uppdrag, a vakt or a period of the sweeps' fixtures begins or ends. */
const TURNING_DAYS = ['2026-12-14', '2026-12-18', '2027-01-31', '2027-03-29'];

/**
 * Every day of the spec's year. In a mutation run every sixth, which meets each weekday in turn, with the turning days, the day on
 * each side of them and the year's last: the sweeps over the year are run again for every mutant they cover, and were most of the
 * time this spec took for one (slice 1 of the nightly gate, 2026-12-27). An ordinary run asks every day.
 */
const yearDays = (): string[] => {
  const days: string[] = [];
  for (let at = day('2026-08-17'); at <= day('2027-06-11'); at = new Date(at.getTime() + 86_400_000)) days.push(at.toISOString().slice(0, 10));
  const step = strykerSize(1, 6);
  const near = new Set(TURNING_DAYS.flatMap((date) => [-1, 0, 1].map((by) => new Date(day(date).getTime() + by * 86_400_000).toISOString().slice(0, 10))));
  return days.filter((date, index) => index % step === 0 || near.has(date) || index === days.length - 1);
};

describe('pröva en överlämning: the ordinance’s span is a limit on the year', () => {
  // The successor has 12 hours a week of their own all year, 516 of the 43 weeks; the leaving teacher's post is 8 a week.
  const own = (): LoadInput => ({
    ...loadInput(),
    requirements: [requirement('r1', '7A', 'Matematik', { lessonsPerWeek: 8 }), requirement('r4', '8A', 'Matematik', { teacherId: TO, lessonsPerWeek: 12 })],
  });

  it.each([
    ['2026-08-17', '860'],
    ['2027-01-11', '692'],
  ])('counts the successor’s own hours before the date: from %s the year is %s hours and refused', async (fromDate, hours) => {
    loadOf(own());
    jest.mocked(readScopeVersions).mockResolvedValue([SCOPE]);
    policyOf({ assignmentScopeMode: 'REFUSE' });
    const data = world();
    data.lessons = [];
    const { service: handover, tx } = service(data);
    tx.teacherDuty.findMany.mockResolvedValue([] as never);
    tx.supervisionShift.findMany.mockResolvedValue([] as never);
    const preview = await handover.preview(dto({ fromDate }), admin);
    expect(preview.canRun).toBe(false);
    expect(preview.load.fromDateFindings).toEqual([expect.objectContaining({ code: 'STAFF_TEACHER_OVER_SCOPE', mode: 'REFUSE', params: expect.objectContaining({ hours }) })]);
  });

  it('says nothing of the span where the handover adds no hour, though the successor is over it already', async () => {
    loadOf({
      ...loadInput(),
      requirements: [
        requirement('r1', '7A', 'Matematik', { lessonsPerWeek: 0 }),
        requirement('r4', '8A', 'Matematik', { teacherId: TO, lessonsPerWeek: 30, endDate: '2026-12-18' }),
        requirement('r5', '9A', 'Matematik', { teacherId: TO, lessonsPerWeek: 4 }),
      ],
    });
    jest.mocked(readScopeVersions).mockResolvedValue([SCOPE]);
    policyOf({ assignmentScopeMode: 'REFUSE' });
    const data = world();
    data.lessons = [];
    const { service: handover, tx } = service(data);
    tx.teacherDuty.findMany.mockResolvedValue([] as never);
    tx.supervisionShift.findMany.mockResolvedValue([] as never);
    const preview = await handover.preview(dto(), admin);
    expect(preview.load.fromDateFindings).toEqual([]);
    expect(preview.canRun).toBe(true);
  });

  it('warns and refuses nothing where the rektor has registered an exception for the successor, as the write does', async () => {
    loadOf(own());
    jest.mocked(readScopeVersions).mockResolvedValue([SCOPE]);
    policyOf({ assignmentScopeMode: 'REFUSE' });
    jest.mocked(withScopeAssessments).mockImplementationOnce(async (_tx, input) => ({
      ...input,
      scopeAssessments: new Map([[TO, { levelHours: null, exceptionKind: 'SMALL_GROUP' as const, ownInitiativeOn: null, note: null, decidedAt: '2026-08-01T00:00:00.000Z' }]]),
    }));
    const data = world();
    data.lessons = [];
    const preview = await service(data).service.preview(dto(), admin);
    expect(preview.canRun).toBe(true);
    expect(preview.load.fromDateFindings).toEqual([expect.objectContaining({ code: 'STAFF_TEACHER_OVER_SCOPE', mode: 'WARN' })]);
    expect(withScopeAssessments).toHaveBeenCalledWith(expect.anything(), expect.anything(), [SCOPE], YEAR);
  });
});

/** The school has recorded a behörighet, another teacher's: the question is asked, and the successor has none. */
const othersOnly = (input: LoadInput): LoadInput => ({
  ...input,
  qualifications: [{ userId: OTHER, subjectId: 'subject-Matematik', minGradeLevel: 7, maxGradeLevel: 9, kind: 'LEGITIMATION', validFrom: null, validTo: null }],
});

describe('pröva en överlämning: nobody is put on two dated lessons at once', () => {
  const lesson = (id: string, over: Record<string, unknown> = {}) => row({ id, ...over });
  // The successor's lesson 08:30–09:30 in Stockholm, over the second half of the leaving teacher's 08:00–09:00.
  const theirs = (over: Record<string, unknown> = {}) => ({
    id: 's1',
    date: day('2027-01-18'),
    startsAt: instant('2027-01-18T07:30:00'),
    endsAt: instant('2027-01-18T08:30:00'),
    subjectId: 'subject-NO',
    studentGroupId: 'group-8A',
    ...over,
  });
  const ask = async (rows: unknown[], successorRows: unknown[], successorAbsences: unknown[] = []) => {
    findConflicts.mockResolvedValue([]);
    const data = world();
    data.lessons = [master('l1')];
    data.rows = rows;
    data.successorRows = successorRows;
    data.successorAbsences = successorAbsences;
    const made = service(data);
    return { preview: await made.service.preview(dto(), admin), tx: made.tx };
  };

  it('asks the publication about the rows the draft does not give the leaving teacher, and counts none it has as added by hand', async () => {
    jest.mocked(publishModeOf).mockResolvedValue('DRAFT' as never);
    jest.mocked(rowsAwaitingPublication).mockResolvedValue(new Set(['c2']));
    const later = { date: day('2027-01-25'), startsAt: instant('2027-01-25T07:00:00'), endsAt: instant('2027-01-25T08:00:00') };
    const { preview } = await ask([lesson('c1'), lesson('c2', { masterLessonId: 'l99', ...later }), lesson('c3', { masterLessonId: null, date: day('2027-02-01'), startsAt: instant('2027-02-01T07:00:00'), endsAt: instant('2027-02-01T08:00:00') })], []);
    expect(preview.calendar).toMatchObject({ takenOver: 1, manual: 1, busy: 0 });
    expect(rowsAwaitingPublication).toHaveBeenCalledTimes(1);
    const [, school, fromId, asked] = jest.mocked(rowsAwaitingPublication).mock.calls[0]!;
    expect([school, fromId, asked.map((entry) => entry.id)]).toEqual([{ schoolId: 'school', academicYearId: YEAR }, FROM, ['c2', 'c3']]);
    expect(preview.notes).toContainEqual({ code: 'MANUAL_ROWS', params: { count: 1 } });
  });

  it('asks the publication about no row when only a part of the tjänst goes: none is added by hand then', async () => {
    findConflicts.mockResolvedValue([]);
    await service().service.preview(dto({ requirementIds: ['r2'] }), admin);
    expect(rowsAwaitingPublication).not.toHaveBeenCalled();
  });

  it('leaves a row at a time the successor has a lesson, and lists it with what they have then', async () => {
    const { preview, tx } = await ask([lesson('c1')], [theirs()]);
    expect(preview.calendar).toMatchObject({ takenOver: 0, busy: 1 });
    expect(preview.calendar.busyRows).toEqual([
      { date: '2027-01-18', startTime: '08:00', endTime: '09:00', subjectName: 'Matematik', groupName: '7A', conflicts: [{ kind: 'LESSON', subjectName: 'NO', groupName: '8A', startDate: '2027-01-18', startTime: '08:30', endTime: '09:30' }] },
    ]);
    // The rows the vikarie rule asks of: held or to be held, any role.
    expect(tx.calendarLesson.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { schoolId: 'school', date: { gte: day('2027-01-11'), lte: day('2027-06-11') }, status: { in: ['SCHEDULED', 'COMPLETED'] }, teachers: { some: { teacherId: TO } } } }));
  });

  it('takes a row whose times only touch the successor’s, or are on another day', async () => {
    const after = theirs({ startsAt: instant('2027-01-18T08:00:00'), endsAt: instant('2027-01-18T09:00:00') });
    const before = theirs({ id: 's2', startsAt: instant('2027-01-18T06:00:00'), endsAt: instant('2027-01-18T07:00:00') });
    const otherDay = theirs({ id: 's3', date: day('2027-01-19'), startsAt: instant('2027-01-19T07:00:00'), endsAt: instant('2027-01-19T08:00:00') });
    const { preview } = await ask([lesson('c1')], [before, after, otherDay]);
    expect(preview.calendar).toMatchObject({ takenOver: 1, busy: 0, busyRows: [] });
  });

  it('gives the successor one of two rows of the leaving teacher at one time', async () => {
    const { preview } = await ask([lesson('c1'), lesson('c2', { masterLessonId: null })], []);
    expect(preview.calendar).toMatchObject({ takenOver: 1, manual: 0, busy: 1 });
  });

  it('says in Utkast that the publication puts the successor on a lesson’s busy row, and not on a hand-made one', async () => {
    jest.mocked(publishModeOf).mockResolvedValue('DRAFT' as never);
    const ofLesson = await ask([lesson('c1')], [theirs()]);
    expect(ofLesson.preview.notes).toContainEqual({ code: 'DRAFT_BUSY_ROWS_FOLLOW_PUBLISH', params: { count: 1 } });
    const byHand = await ask([lesson('c1', { masterLessonId: null })], [theirs()]);
    expect(byHand.preview.notes.map((note) => note.code)).not.toContain('DRAFT_BUSY_ROWS_FOLLOW_PUBLISH');
    jest.mocked(publishModeOf).mockResolvedValue('DIRECT' as never);
    const direct = await ask([lesson('c1')], [theirs()]);
    expect(direct.preview.notes.map((note) => note.code)).not.toContain('DRAFT_BUSY_ROWS_FOLLOW_PUBLISH');
  });

  it.each([
    ['a hand-made row', { masterLessonId: null }],
    ['a row another stands in on beside the leaving teacher', { teachers: [{ teacherId: FROM, role: 'LEAD' }, { teacherId: OTHER, role: 'SUBSTITUTE' }] }],
  ])('leaves %s at a busy time', async (_name, over) => {
    const { preview } = await ask([lesson('c1', over)], [theirs()]);
    expect(preview.calendar).toMatchObject({ takenOver: 0, manual: 0, otherSubstitute: 0, busy: 1 });
  });

  it.each([
    ['the successor already stands in on it', { teachers: [{ teacherId: TO, role: 'SUBSTITUTE' }] }, { becomesOrdinary: 1 }],
    ['the successor is already its second teacher', { teachers: [{ teacherId: FROM, role: 'LEAD' }, { teacherId: TO, role: 'ASSISTANT' }] }, { takenOver: 1 }],
    ['it is cancelled', { status: 'CANCELLED' }, { cancelled: 1 }],
    ['another stands in and the leaving teacher is not on it', { teachers: [{ teacherId: OTHER, role: 'SUBSTITUTE' }] }, { otherSubstitute: 1 }],
  ])('counts a row as ever when %s: it books nobody', async (_name, over, counted) => {
    const { preview } = await ask([lesson('c1', over)], [theirs()]);
    expect(preview.calendar).toMatchObject({ ...counted, busy: 0 });
  });

  it('gives over a row in an absence of the successor’s, and says how many and the first', async () => {
    const away = { startsAt: instant('2027-01-18T00:00:00'), endsAt: instant('2027-01-25T23:00:00') };
    const rows = [
      lesson('c1'),
      lesson('c2', { date: day('2027-01-25'), startsAt: instant('2027-01-25T07:00:00'), endsAt: instant('2027-01-25T08:00:00') }),
      // After the absence.
      lesson('c3', { date: day('2027-02-01'), startsAt: instant('2027-02-01T07:00:00'), endsAt: instant('2027-02-01T08:00:00') }),
      // Cancelled: nothing is held.
      lesson('c4', { status: 'CANCELLED' }),
    ];
    const { preview, tx } = await ask(rows, [], [away]);
    expect(preview.calendar).toMatchObject({ takenOver: 3, cancelled: 1, busy: 0 });
    expect(preview.notes).toContainEqual({ code: 'SUCCESSOR_ABSENT', params: { count: 2, first: '2027-01-18' } });
    expect(recordRead).toHaveBeenCalledWith(tx, 'STAFF_ABSENCES', [TO], 'WEB');
    expect(tx.teacherAbsence.findMany).toHaveBeenCalledWith({ where: { userId: TO, status: 'ACTIVE', endsAt: { gt: day('2027-01-11') } }, select: { startsAt: true, endsAt: true } });
  });

  it('counts among the absent a row the successor already stands in on', async () => {
    const away = { startsAt: instant('2027-01-18T00:00:00'), endsAt: instant('2027-01-25T23:00:00') };
    const { preview } = await ask([lesson('c1', { teachers: [{ teacherId: TO, role: 'SUBSTITUTE' }] })], [], [away]);
    expect(preview.calendar).toMatchObject({ becomesOrdinary: 1 });
    expect(preview.notes).toContainEqual({ code: 'SUCCESSOR_ABSENT', params: { count: 1, first: '2027-01-18' } });
  });

  it('says nothing of the successor’s absences when no row falls in one', async () => {
    const { preview, tx } = await ask([lesson('c1')], [], [{ startsAt: instant('2027-03-01T00:00:00'), endsAt: instant('2027-03-02T00:00:00') }]);
    expect(preview.notes.map((note) => note.code)).not.toContain('SUCCESSOR_ABSENT');
    expect(recordRead).not.toHaveBeenCalledWith(tx, 'STAFF_ABSENCES', [TO], 'WEB');
  });
});

describe('pröva en överlämning: the edges', () => {
  it('takes the year’s last day as a date', async () => {
    await expect(service().service.preview(dto({ fromDate: '2027-06-11' }), admin)).resolves.toMatchObject({ fromDate: '2027-06-11' });
  });

  it('does not count a post over on its last day', async () => {
    const preview = await service().service.preview(dto({ fromDate: '2026-12-18' }), admin);
    expect(preview.posts.find((post) => post.requirementId === 'r3')).toMatchObject({ status: 'GOES' });
  });

  it('asks only of the board’s decisions that still stand', async () => {
    const { service: handover, tx } = service();
    await handover.preview(dto(), admin);
    expect(tx.supervisionCover.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { shiftId: { in: ['s1'] }, endsAt: { gt: expect.any(Date) } } }));
  });

  it('holds an uppdrag that has not begun against the successor’s week from its own first day', async () => {
    const data = world();
    // The successor's lesson ends in January; the uppdrag begins in March.
    data.lessons = [master('l5', { teacherId: TO, studentGroupId: 'group-8A', studentGroup: { name: '8A', gradeLevel: 8 }, startTime: time('15:00'), endTime: time('16:00'), endDate: day('2027-01-31') })];
    const { service: handover, tx } = service(data);
    tx.teacherDuty.findMany.mockResolvedValue([
      { id: 'd1', userId: FROM, kind: 'OTHER', label: 'Vår', minutesPerWeek: 30, countsAsTeaching: false, validFrom: day('2027-03-01'), validTo: null, slots: [{ availabilityConstraint: { dayOfWeek: 1, startTime: time('15:30'), endTime: time('16:00') } }] },
    ] as never);
    tx.supervisionShift.findMany.mockResolvedValue([] as never);
    const preview = await handover.preview(dto(), admin);
    expect(preview.duties).toEqual([expect.objectContaining({ action: 'MOVE', conflicts: [] })]);
  });

  it('does not say today has passed', async () => {
    jest.useFakeTimers().setSystemTime(instant('2027-01-11T09:00:00'));
    try {
      const preview = await service().service.preview(dto({ fromDate: '2027-01-11' }), admin);
      expect(preview.today).toBe('2027-01-11');
      expect(preview.notes.map((note) => note.code)).not.toContain('DATE_IN_PAST');
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves one teacher on a lesson where the successor was the second and becomes the first', async () => {
    findConflicts.mockResolvedValue([]);
    const data = world();
    data.lessons = [master('l1', { coTeacherId: TO })];
    await service(data).service.preview(dto(), admin);
    expect(walksAfterTeacherChange).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'school', TO, [expect.objectContaining({ id: 'l1', teacherId: TO, coTeacherId: null })]);
  });

  it('asks the class’s break of no lesson that is locked already', async () => {
    findConflicts.mockResolvedValue([]);
    const lunch = jest.spyOn(lessonJudge, 'lunchRefusalOf');
    const data = world();
    data.lessons = [master('l1', { isGenerated: true, isLocked: true })];
    const preview = await service(data).service.preview(dto(), admin);
    expect(preview.lessons[0]).toMatchObject({ status: 'GOES' });
    expect(lunch).not.toHaveBeenCalled();
    lunch.mockRestore();
  });

  it('says a walk between buildings the successor would not make, as the lesson’s own edit says it', async () => {
    findConflicts.mockResolvedValue([]);
    const walk = { party: 'TEACHER', name: 'Teo Ting', from: 'Norra', to: 'Södra', minutes: 20, gap: 5, other: 'NO', time: '09:05–10:00' };
    walksAfterTeacherChange.mockResolvedValue([{ code: 'TRAVEL_TIME_SHORT', params: walk }]);
    const preview = await service().service.preview(dto(), admin);
    expect(preview.notes).toContainEqual({ code: 'TRAVEL_TIME_SHORT', params: walk });
    // Asked of the lessons that go, over the weeks from the date: l1 is cut at it, l2 clashes with a pass and stays, and the parked l3 goes along.
    expect(walksAfterTeacherChange.mock.calls[0]![4]).toEqual([
      expect.objectContaining({ id: 'l1', teacherId: TO, startDate: day('2027-01-11') }),
      expect.objectContaining({ id: 'l3', isParked: true }),
    ]);
  });

  it('refuses a post’s lesson chosen by name with its own sentence', async () => {
    await expect(service().service.preview(dto({ lessonIds: ['l1'] }), admin)).rejects.toMatchObject({ response: { code: 'TEACHER_HANDOVER_LESSON_ON_POST' } });
    await expect(service().service.preview(dto({ lessonIds: ['no-such-lesson'] }), admin)).rejects.toMatchObject({ response: { code: 'TEACHER_HANDOVER_SELECTION_UNKNOWN' } });
  });
});

describe('the posts that change teacher ahead', () => {
  const post = (id: string, group: string, subject: string, over: Record<string, unknown> = {}) => ({
    id,
    studentGroupId: `group-${group}`,
    subjectId: `subject-${subject}`,
    teacherId: TO,
    coTeacherId: null,
    studentGroup: { name: group },
    subject: { name: subject },
    _count: { handoverPosts: 1 },
    ...over,
  });
  const entry = (requirementId: string, fromDate: string) => ({
    requirementId,
    fromDate: day(fromDate),
    fromTeacherId: FROM,
    toTeacherId: TO,
    beforeTeacherId: FROM,
    beforeCoTeacherId: null,
    shares: [],
  });
  const asked = (posts: unknown[], rows: unknown[]) => {
    const teachingRequirement = { findMany: jest.fn(async () => posts) };
    const teacherHandoverPost = { findMany: jest.fn(async () => rows) };
    const tx = { teachingRequirement, teacherHandoverPost };
    const prisma = { withRls: jest.fn(async (_user: unknown, fn: (tx: unknown) => unknown) => fn(tx)) } as unknown as PrismaService;
    return { tx, run: () => new TeacherHandoverService(prisma, {} as MasterLessonsService).upcoming(YEAR, admin) };
  };

  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-09-01T10:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  it('names them by class and subject in order, with the date each one changes, and leaves out what has changed', async () => {
    const { tx, run } = asked(
      [post('r2', '8B', 'NO'), post('r1', '7A', 'Matematik'), post('r3', '7A', 'Bild')],
      [entry('r2', '2027-01-11'), entry('r1', '2027-03-01'), entry('r3', '2026-08-31')],
    );

    await expect(run()).resolves.toEqual({
      posts: [
        { groupName: '7A', subjectName: 'Matematik', from: '2027-03-01' },
        { groupName: '8B', subjectName: 'NO', from: '2027-01-11' },
      ],
    });
    expect(tx.teachingRequirement.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { academicYearId: YEAR, handoverPosts: { some: {} } } }));
  });

  it('counts today as the school’s day, not the server’s', async () => {
    // Half past eleven in the evening UTC is already the 11th in Stockholm: the post has changed teacher.
    jest.setSystemTime(new Date('2027-01-10T23:30:00.000Z'));
    const { run } = asked([post('r1', '7A', 'Matematik')], [entry('r1', '2027-01-11')]);

    await expect(run()).resolves.toEqual({ posts: [] });
  });

  it('leaves out a post that ends before its date', async () => {
    const { run } = asked([post('r1', '7A', 'Matematik', { endDate: day('2026-12-18') })], [entry('r1', '2027-01-11')]);

    await expect(run()).resolves.toEqual({ posts: [] });
  });

  it('asks nothing further of a year with no handed-over post', async () => {
    const { tx, run } = asked([], []);

    await expect(run()).resolves.toEqual({ posts: [] });
    expect(tx.teacherHandoverPost.findMany).not.toHaveBeenCalled();
    expect(schoolTimezone).not.toHaveBeenCalled();
  });
});

// Last in the file: a mutation run stops at the first test that fails, so a mutant that any test above kills never pays for the sweeps.
describe('pröva en överlämning: without HR-läs the date says nothing about the tjänst', () => {
  // A period in the successor's post, a post and an uppdrag that end in the year, and both the load and the span refused.
  const changing = (): LoadInput => ({
    ...loadInput(),
    employments: [
      {
        userId: TO,
        employmentPercent: 100,
        reductionPercent: 0,
        contractKind: 'FERIE',
        teachingTargetMinutesPerWeek: 700,
        signature: null,
        periods: [{ validFrom: '2027-01-31', validTo: '2027-03-29', employmentPercent: 37, reductionPercent: 0, teachingTargetMinutesPerWeek: 260 }],
      },
    ],
    requirements: [
      requirement('r1', '7A', 'Matematik'),
      requirement('r2', '7B', 'NO', { teacherId: OTHER, coTeacherId: FROM }),
      requirement('r3', '7C', 'Bild', { endDate: '2026-12-18', lessonsPerWeek: 8 }),
      requirement('r4', '8A', 'Matematik', { teacherId: TO, lessonsPerWeek: 9 }),
    ],
  });

  /** The answer without what is of the lessons, the calendar and the dates themselves: none of those is read from the tjänst. */
  const beyondLessons = (preview: Awaited<ReturnType<TeacherHandoverService['preview']>>) => {
    // The hash is of the answer with its date (handover-hash.ts): it differs from day to day and holds nothing of the tjänst.
    const { hash: _hash, fromDate: _date, lessons: _lessons, calendar: _calendar, summary: _summary, notes, posts, duties, shifts, classes, exams, ...rest } = preview;
    const ofTheDate = ['DATE_IN_PAST', 'DATE_BEFORE_YEAR', 'CUT_LESSONS_KEPT', 'PLACED_LESSONS', 'BLOCK_LESSONS', 'PARKED_LESSONS', 'SUCCESSOR_ALREADY_ON', 'SHARED_LESSONS', 'MANUAL_ROWS', 'LEAVING_SUBSTITUTES', 'DIRECT_ASK', 'PLANNED_LOAD_WHOLE_YEAR'];
    return {
      ...rest,
      notes: notes.filter((note) => !ofTheDate.includes(note.code)),
      posts: posts.map(({ status: _status, ...post }) => post),
      duties: duties.map(({ action: _action, conflicts: _conflicts, ...duty }) => duty),
      shifts: shifts.map(({ action: _action, changesFrom: _from, conflicts: _conflicts, blocked: _blocked, ...shift }) => shift),
      // Whether a class is ticked, and whether an exam can still go, follow the date against today and the exam's window: no tjänst is read for either.
      classes: classes.map(({ selected: _selected, adds: _adds, removes: _removes, ...row }) => row),
      exams: exams.map(({ status: _status, blocked: _blocked, ...exam }) => exam),
    };
  };

  const answers = async (user: AuthenticatedUser, over: Partial<HandoverPreviewDto>, days: string[] = yearDays()): Promise<Set<string>> => {
    const { service: handover } = service();
    const seen = new Set<string>();
    for (const fromDate of days) seen.add(JSON.stringify(beyondLessons(await handover.preview(dto({ ...over, fromDate }), user))));
    return seen;
  };
  // The post r3 and the uppdrag d2 end on this day, and the reader sees that. What is over is not counted, so the answer may differ after it, and nowhere else.
  const END = '2026-12-18';

  beforeEach(() => {
    loadOf(changing());
    jest.mocked(readScopeVersions).mockResolvedValue([SCOPE]);
    policyOf({ overAllocationMode: 'REFUSE', assignmentScopeMode: 'REFUSE' });
    findConflicts.mockResolvedValue([]);
  });

  it.each([
    ['everything', {}],
    ['one post', { requirementIds: ['r1'] }],
    ['the post that ends', { requirementIds: ['r3'] }],
    ['a co-taught post, no uppdrag, no pass', { requirementIds: ['r2'], dutyIds: [], supervisionShiftIds: [] }],
    ['uppdrag and passes only', { requirementIds: [] }],
  ])('answers the same on every day up to an end the reader sees, and on every day after it: %s', async (_name, selection) => {
    expect((await answers(planner, selection, yearDays().filter((date) => date <= END))).size).toBe(1);
    expect((await answers(planner, selection, yearDays().filter((date) => date > END))).size).toBe(1);
  });

  it('answers the same all year when nothing chosen ends', async () => {
    expect((await answers(planner, { requirementIds: ['r1', 'r2'], dutyIds: ['d1'], supervisionShiftIds: ['s1'] })).size).toBe(1);
  });

  it.each([
    ['a post', { requirementIds: ['r3'], dutyIds: [], supervisionShiftIds: [] }, '2026-12-18', ['STAFF_TEACHER_NOT_QUALIFIED']],
    ['an uppdrag', { requirementIds: [], dutyIds: ['d2'], supervisionShiftIds: [] }, '2026-12-18', []],
    ['a pass', { requirementIds: [], dutyIds: [], supervisionShiftIds: ['s1'] }, '2026-12-14', []],
  ])('counts for a reader without HR-läs nothing that is over before the date: %s', async (_name, selection, last, onTheLastDay) => {
    loadOf(othersOnly(loadInput()));
    policyOf({ qualificationMode: 'WARN' });
    const { service: handover, tx } = service();
    tx.teacherDuty.findMany.mockResolvedValue([{ id: 'd2', userId: FROM, kind: 'OTHER', label: 'Slut', minutesPerWeek: 30, countsAsTeaching: true, validFrom: null, validTo: day('2026-12-18'), slots: [] }] as never);
    tx.supervisionShift.findMany.mockResolvedValue([{ id: 's1', userId: FROM, dayOfWeek: 1, startTime: time('15:45'), endTime: time('16:05'), validFrom: null, validTo: day('2026-12-14'), area: { name: 'Gården', countsAsTeaching: true } }] as never);
    const told = async (fromDate: string, chosen: Partial<HandoverPreviewDto>) => (await handover.preview(dto({ ...chosen, fromDate }), planner)).load;
    const without = await told('2027-01-11', { requirementIds: [], dutyIds: [], supervisionShiftIds: [] });
    const over = await told('2027-01-11', selection);
    expect(over.successor.year.minutes).toBe(without.successor.year.minutes);
    expect(over.yearFindings).toEqual([]);
    // On its last day it still goes over, and is counted whole.
    const still = await told(last, selection);
    expect(still.successor.year.minutes).toBeGreaterThan(without.successor.year.minutes);
    expect(still.yearFindings.map((finding) => finding.code)).toEqual(onTheLastDay);
  });

  it('counts for nobody a post that stays because the database would refuse it', async () => {
    loadOf({ ...loadInput(), requirements: [requirement('r1', '7A', 'Matematik', { teacherId: OTHER, coTeacherId: FROM, shares: [{ teacherId: TO, lessons: 1, minutes: 60 }] })] });
    const { service: handover } = service();
    const minutes = async (requirementIds: string[]) => (await handover.preview(dto({ requirementIds }), planner)).load.successor.year.minutes;
    expect(await minutes(['r1'])).toBe(await minutes([]));
  });

  it('does not lay a no on the behörighet to the whole year', async () => {
    loadOf(othersOnly(loadInput()));
    policyOf({ qualificationMode: 'REFUSE' });
    const preview = await service().service.preview(dto(), planner);
    expect(preview.canRun).toBe(false);
    expect(preview.notes.map((note) => note.code)).not.toContain('REFUSED_ON_WHOLE_YEAR');
  });

  it('answers a reader with HR-läs by the date, which is what the sweep would see', async () => {
    expect((await answers(admin, {})).size).toBeGreaterThan(1);
  });

  it('says that a no on the load or the span may be another answer to somebody who sees the employments', async () => {
    const note = { code: 'REFUSED_ON_WHOLE_YEAR', params: {} };
    const { service: handover } = service();
    const told = await handover.preview(dto(), planner);
    expect(told.canRun).toBe(false);
    expect(told.notes).toContainEqual(note);
    // Not to the reader who sees them, and not beside a yes.
    expect((await handover.preview(dto(), admin)).notes).not.toContainEqual(note);
    policyOf({ overAllocationMode: 'WARN', assignmentScopeMode: 'WARN' });
    const warned = await handover.preview(dto(), planner);
    expect(warned.canRun).toBe(true);
    expect(warned.notes).not.toContainEqual(note);
  });
});

describe('postHistory: the changes of teacher a post has had, by name', () => {
  const change = (fromDate: string, fromTeacherId: string | null, toTeacherId: string | null) => ({
    requirementId: 'r1', fromDate: new Date(`${fromDate}T00:00:00.000Z`), fromTeacherId, toTeacherId, beforeTeacherId: fromTeacherId, beforeCoTeacherId: null, shares: [],
  });
  const asked = (rows: unknown[], people: unknown[] = []) => {
    const tx = { teacherHandoverPost: { findMany: jest.fn(async () => rows) }, user: { findMany: jest.fn(async () => people) } };
    const prisma = { withRls: jest.fn(async (_user: unknown, fn: (tx: unknown) => unknown) => fn(tx)) } as unknown as PrismaService;
    return { tx, run: () => new TeacherHandoverService(prisma, {} as MasterLessonsService).postHistory('r1', admin) };
  };

  it('names who left and who took over at each date, and leaves a person who is gone unnamed', async () => {
    const { run } = asked(
      [change('2026-10-12', FROM, TO), change('2027-02-01', TO, 'gone'), change('2027-03-01', null, FROM)],
      [{ id: FROM, firstName: 'Anna', lastName: 'Ek' }, { id: TO, firstName: 'Bo', lastName: 'Lind' }],
    );

    await expect(run()).resolves.toEqual({
      changes: [
        { fromDate: '2026-10-12', from: 'Anna Ek', to: 'Bo Lind' },
        { fromDate: '2027-02-01', from: 'Bo Lind', to: null },
        { fromDate: '2027-03-01', from: null, to: 'Anna Ek' },
      ],
    });
  });

  it('asks for no names when the post has never changed teacher', async () => {
    const { tx, run } = asked([]);

    await expect(run()).resolves.toEqual({ changes: [] });
    expect(tx.user.findMany).not.toHaveBeenCalled();
  });
});
