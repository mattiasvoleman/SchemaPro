import { BadRequestException, NotFoundException } from '@nestjs/common';
import { recordRead } from '../access-log/access-log';
import * as lessonJudge from '../calendar/lesson-judge';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import type { MasterLessonsService } from '../calendar/master-lessons.service';
import { schoolTimezone } from '../cover/cover-context';
import type { PrismaService } from '../database/prisma.service';
import { mustAsk, readDirectReachFacts } from '../publication/direct-reach';
import { publishModeOf } from '../publication/publish-mode';
import { readScopeVersions } from '../staffing/assignment-scope-reader';
import { readLoadInput } from '../staffing/load-input';
import { readCheckPolicy } from '../staffing/staffing-enforcement';
import { DEFAULT_LOAD_POLICY, type LoadInput, type LoadRequirement } from '../staffing/teacher-load';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import type { HandoverPreviewDto } from './dto/handover-preview.dto';
import { TeacherHandoverService } from './teacher-handover.service';

jest.mock('../access-log/access-log', () => ({ recordRead: jest.fn() }));
jest.mock('../cover/cover-context', () => ({ ...jest.requireActual('../cover/cover-context'), schoolTimezone: jest.fn() }));
jest.mock('../publication/direct-reach', () => ({ readDirectReachFacts: jest.fn(), mustAsk: jest.fn() }));
jest.mock('../publication/publish-mode', () => ({ publishModeOf: jest.fn() }));
jest.mock('../staffing/assignment-scope-reader', () => ({ readScopeVersions: jest.fn() }));
jest.mock('../staffing/load-input', () => ({ readLoadInput: jest.fn() }));
jest.mock('../staffing/staffing-enforcement', () => ({ readCheckPolicy: jest.fn(), batchedQualificationSource: jest.fn(() => ({})), lessonQualificationFindings: jest.fn(async () => []) }));
jest.mock('../year-rollover/projected-rosters', () => ({ rostersOfYear: jest.fn() }));
jest.mock('../optimization/other-school-holds', () => ({ readOtherSchoolHolds: jest.fn(async () => ({ holds: [] })) }));

const FROM = '00000000-0000-4000-8000-000000000001';
const TO = '00000000-0000-4000-8000-000000000002';
const OTHER = '00000000-0000-4000-8000-000000000003';
const YEAR = '00000000-0000-4000-8000-000000000010';

const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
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
  date: day('2027-01-18'),
  startsAt: instant('2027-01-18T07:00:00'),
  status: 'SCHEDULED',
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
    studentGroup: { findMany: jest.fn(async () => [{ id: 'group-7A', name: '7A' }, { id: 'group-7B', name: '7B' }]) },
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
    calendarLesson: { findMany: jest.fn(async () => data.rows) },
    teacherAbsence: { count: jest.fn(async () => data.absences) },
    availabilityConstraint: { findMany: jest.fn(async () => []) },
    roomBooking: { findMany: jest.fn(async () => []) },
  };
}

const admin = { role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', schoolId: 'school', userId: OTHER, channel: 'WEB' } as unknown as AuthenticatedUser;

const findConflicts = jest.fn();

function service(data: World = world()) {
  const tx = txOf(data);
  const prisma = { withRls: jest.fn(async (_user: unknown, fn: (tx: unknown) => unknown) => fn(tx)) } as unknown as PrismaService;
  return { tx, service: new TeacherHandoverService(prisma, { findConflicts, readWholeDay: jest.fn(async () => []) } as unknown as MasterLessonsService) };
}

const dto = (over: Partial<HandoverPreviewDto> = {}): HandoverPreviewDto => ({ academicYearId: YEAR, fromTeacherId: FROM, toTeacherId: TO, fromDate: '2027-01-11', ...over });

beforeEach(() => {
  jest.clearAllMocks();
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
      { kind: 'CHANGEOVER', subjectName: 'Matematik', groupName: '8A', dayOfWeek: 1, startTime: '15:00', endTime: '16:00', recurrence: 'ALL_WEEKS', startDate: null, endDate: null },
      { kind: 'LESSON' },
      { kind: 'UNAVAILABLE' },
    ]);
    // The successor's own pass at the lesson's time, which the clash rule does not read.
    expect(preview.lessons[1]!.conflicts).toEqual([{ kind: 'SUPERVISION', areaName: 'Matsalen', dayOfWeek: 2, startTime: '08:30', endTime: '08:50', startDate: null, endDate: null }]);
    // The successor was asked as the teacher over the weeks from the date, without the co-teacher, the room or the pupils.
    expect(findConflicts.mock.calls[0]![3]).toMatchObject({ teacherId: TO, coTeacherId: null, roomId: null, startDate: day('2027-01-11') });
    expect(preview.summary).toEqual({ posts: 2, lessons: 3, lessonsClashing: 2, duties: 1, shifts: 1, classes: 2, exams: 1 });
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
    expect(preview.exams).toEqual([{ examId: 'e1', name: 'Prov 1', windowFrom: '2027-03-01', windowTo: '2027-03-05', successorAlready: true, selected: true, conflicts: [] }]);
  });

  it('counts no dated row of a lesson that clashes and stays', async () => {
    const { service: handover } = service();
    const preview = await handover.preview(dto(), admin);
    // Six rows are of the lesson that clashes; the two of no lesson are hand-made and a substitute; the one of another teacher's lesson stays.
    expect(preview.calendar).toEqual({ takenOver: 0, becomesOrdinary: 0, otherSubstitute: 0, passed: 0, passedWithAttendance: 0, manual: 1, leavingSubstitutes: 1, cancelled: 0, clashing: 5, staying: 1 });
  });

  it('counts the dated lessons: the vikarie who becomes ordinary, the one who stays, the passed and the hand-made', async () => {
    findConflicts.mockResolvedValue([]);
    const { service: handover } = service();
    const preview = await handover.preview(dto(), admin);
    expect(preview.calendar).toEqual({ takenOver: 1, becomesOrdinary: 1, otherSubstitute: 1, passed: 2, passedWithAttendance: 1, manual: 1, leavingSubstitutes: 1, cancelled: 0, clashing: 0, staying: 1 });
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
    expect(preview.summary).toEqual({ posts: 0, lessons: 0, lessonsClashing: 0, duties: 0, shifts: 0, classes: 0, exams: 0 });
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
    expect(preview.load.successor.fromDate.target).toBeNull();
    expect(preview.load.successor.year.target).not.toBeNull();
    expect(preview.load.leaving.fromDate.target).toBeNull();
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
    const named = await handover.preview(dto({ requirementIds: [], lessonIds: ['l9'] }), admin);
    expect(named.lessons.map((lesson) => lesson.selected)).toEqual([false, true]);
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
    const dated = jest.fn(async (args: { where: { status?: unknown } }) =>
      args.where.status
        ? [
            { startsAt: instant('2027-03-03T09:45:00'), endsAt: instant('2027-03-03T10:45:00'), subject: { name: 'NO' }, studentGroup: { name: '8A' } },
            { startsAt: instant('2027-03-03T10:00:00'), endsAt: instant('2027-03-03T11:00:00'), subject: { name: 'Bild' }, studentGroup: { name: '8B' } },
          ]
        : data.rows,
    );
    tx.calendarLesson.findMany = dated as never;
    tx.availabilityConstraint.findMany.mockResolvedValue([{ dayOfWeek: 3, startTime: time('10:30'), endTime: time('12:00') }] as never);
    const preview = await handover.preview(dto(), admin);
    expect(preview.exams.map((exam) => [exam.examId, exam.successorAlready, exam.conflicts])).toEqual([
      [
        'e1',
        false,
        [
          { kind: 'EXAM', label: 'Prov 3', startDate: '2027-03-03', startTime: '10:30', endTime: '11:30' },
          { kind: 'LESSON', subjectName: 'NO', groupName: '8A', startDate: '2027-03-03', startTime: '10:45', endTime: '11:45' },
          { kind: 'UNAVAILABLE', dayOfWeek: 3, startTime: '10:30', endTime: '12:00', startDate: '2027-03-03' },
        ],
      ],
      ['e2', false, []],
      ['e4', true, []],
    ]);
    expect(dated).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: { not: 'CANCELLED' }, teachers: { some: { teacherId: TO } } }) }));
  });

  it('counts the dated lessons from the date and no earlier', async () => {
    const { service: handover, tx } = service();
    await handover.preview(dto(), admin);
    expect(tx.calendarLesson.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ date: { gte: day('2027-01-11'), lte: day('2027-06-11') } }) }));
  });

  it('counts a cancelled row for itself, and leaves the rows before the week a lesson is cut at', async () => {
    findConflicts.mockResolvedValue([]);
    const data = world();
    data.lessons = [master('l1')];
    // Asked from a Wednesday, the Monday lesson is cut at the next week: a row of that week's Monday is the old teacher's.
    data.rows = [row({ date: day('2027-01-18') }), row({ date: day('2027-01-25'), status: 'CANCELLED' }), row({ date: day('2027-01-13') })];
    const preview = await service(data).service.preview(dto({ fromDate: '2027-01-13' }), admin);
    expect(preview.lessons[0]).toMatchObject({ cut: 'AT_WEEK', cutFrom: '2027-01-18' });
    expect(preview.calendar).toMatchObject({ takenOver: 1, cancelled: 1, staying: 1 });
  });

  it('takes the lessons given by hand when the leaving teacher has no post left and no list is sent', async () => {
    jest.mocked(readLoadInput).mockResolvedValue({ year: {}, input: { ...loadInput(), requirements: [] } } as never);
    const { service: handover } = service();
    expect((await handover.preview(dto(), admin)).lessons.map((lesson) => lesson.selected)).toEqual([true, true, true, true]);
    expect((await handover.preview(dto({ requirementIds: [] }), admin)).lessons.map((lesson) => lesson.selected)).toEqual([false, false, false, false]);
  });

  it('asks nothing of a vakt the successor already holds', async () => {
    const { service: handover, tx } = service();
    const sitting = { bookingId: 'b4', exam: { name: 'Prov 4', windowFrom: day('2027-03-01'), windowTo: day('2027-03-05') } };
    tx.examInvigilator.findMany.mockResolvedValue([
      { teacherId: FROM, examId: 'e4', sitting },
      { teacherId: TO, examId: 'e4', sitting },
    ] as never);
    tx.roomBooking.findMany.mockResolvedValue([{ id: 'b4', startsAt: instant('2027-03-04T09:00:00'), endsAt: instant('2027-03-04T10:00:00') }] as never);
    tx.availabilityConstraint.findMany.mockResolvedValue([{ dayOfWeek: 4, startTime: time('10:00'), endTime: time('12:00') }] as never);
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
