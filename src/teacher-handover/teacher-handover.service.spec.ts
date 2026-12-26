import { BadRequestException, NotFoundException } from '@nestjs/common';
import { recordRead } from '../access-log/access-log';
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
jest.mock('../cover/cover-context', () => ({ schoolTimezone: jest.fn() }));
jest.mock('../publication/direct-reach', () => ({ readDirectReachFacts: jest.fn(), mustAsk: jest.fn() }));
jest.mock('../publication/publish-mode', () => ({ publishModeOf: jest.fn() }));
jest.mock('../staffing/assignment-scope-reader', () => ({ readScopeVersions: jest.fn() }));
jest.mock('../staffing/load-input', () => ({ readLoadInput: jest.fn() }));
jest.mock('../staffing/staffing-enforcement', () => ({ readCheckPolicy: jest.fn() }));
jest.mock('../year-rollover/projected-rosters', () => ({ rostersOfYear: jest.fn() }));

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
  subject: { name: 'Matematik' },
  studentGroup: { name: '7A', gradeLevel: 7 },
  extraGroups: [],
  ...over,
});

const successorLesson = master('l5', { teacherId: TO, studentGroupId: 'group-8A', studentGroup: { name: '8A', gradeLevel: 8 }, startTime: time('15:00'), endTime: time('16:00') });

const row = (over: Record<string, unknown> = {}) => ({
  startsAt: instant('2027-01-18T07:00:00'),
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
      { id: FROM, role: 'TEACHER', isActive: true, deactivatedAt: null, firstName: 'Fia', lastName: 'Före' },
      { id: TO, role: 'TEACHER', isActive: true, deactivatedAt: null, firstName: 'Teo', lastName: 'Ting' },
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
        { teacherId: FROM, examId: 'e1', sitting: { exam: { name: 'Prov 1', windowFrom: day('2027-03-01'), windowTo: day('2027-03-05') } } },
        { teacherId: TO, examId: 'e1', sitting: { exam: { name: 'Prov 1', windowFrom: day('2027-03-01'), windowTo: day('2027-03-05') } } },
      ]),
    },
    masterLesson: {
      findMany: jest.fn(async (args: { where: { id?: unknown } }) => (args.where.id ? [successorLesson] : data.lessons)),
    },
    schoolBreak: { findMany: jest.fn(async () => [{ startDate: day('2027-02-22'), endDate: day('2027-02-26'), minGradeLevel: null, maxGradeLevel: null }]) },
    calendarLesson: { findMany: jest.fn(async () => data.rows) },
    teacherAbsence: { count: jest.fn(async () => data.absences) },
  };
}

const admin = { role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', schoolId: 'school', userId: OTHER, channel: 'WEB' } as unknown as AuthenticatedUser;

const findConflicts = jest.fn();

function service(data: World = world()) {
  const tx = txOf(data);
  const prisma = { withRls: jest.fn(async (_user: unknown, fn: (tx: unknown) => unknown) => fn(tx)) } as unknown as PrismaService;
  return { tx, service: new TeacherHandoverService(prisma, { findConflicts } as unknown as MasterLessonsService) };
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
      { kind: 'LESSON', subjectName: 'Matematik', groupName: '8A', dayOfWeek: 1, startTime: '15:00', endTime: '16:00' },
      { kind: 'CHANGEOVER', subjectName: 'Matematik', groupName: '8A', dayOfWeek: 1, startTime: '15:00', endTime: '16:00' },
      { kind: 'LESSON' },
      { kind: 'UNAVAILABLE' },
    ]);
    // The successor's own pass at the lesson's time, which the clash rule does not read.
    expect(preview.lessons[1]!.conflicts).toEqual([{ kind: 'SUPERVISION', areaName: 'Matsalen', dayOfWeek: 2, startTime: '08:30', endTime: '08:50' }]);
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
    expect(preview.exams).toEqual([{ examId: 'e1', name: 'Prov 1', windowFrom: '2027-03-01', windowTo: '2027-03-05', successorAlready: true, selected: true }]);
  });

  it('counts the dated lessons: the vikarie who becomes ordinary, the one who stays, the passed and the hand-made', async () => {
    const { service: handover } = service();
    const preview = await handover.preview(dto(), admin);
    expect(preview.calendar).toEqual({ takenOver: 1, becomesOrdinary: 1, otherSubstitute: 1, passed: 2, passedWithAttendance: 1, manual: 1, leavingSubstitutes: 1 });
  });

  it('notes what the school should know', async () => {
    const { service: handover } = service();
    const preview = await handover.preview(dto(), admin);
    expect(preview.notes.map((note) => note.code)).toEqual([
      'PLANNED_LOAD_WHOLE_YEAR',
      'LESSONS_GET_LOCKED',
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
  });

  it('cannot run when a refusing finding stands from the date, and records no read without a tjänst', async () => {
    jest.mocked(readCheckPolicy).mockResolvedValue({ qualificationMode: 'OFF', overAllocationMode: 'REFUSE', overAllocationTolerancePercent: 0, fullTimeTeachingMinutesPerWeek: 600, assignmentScopeMode: 'OFF', unstaffedGeneration: 'ALLOW', showsPeriods: true });
    const { service: handover } = service();
    expect((await handover.preview(dto(), admin)).canRun).toBe(false);
    expect(readScopeVersions).not.toHaveBeenCalled();

    jest.mocked(readLoadInput).mockResolvedValue({ year: {}, input: { ...loadInput(), employments: [] } } as never);
    jest.mocked(recordRead).mockClear();
    await handover.preview(dto(), admin);
    expect(recordRead).not.toHaveBeenCalled();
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
    await expect(handover.preview(dto({ requirementIds: ['r4'] }), admin)).rejects.toMatchObject({ response: { code: 'TEACHER_HANDOVER_SELECTION_UNKNOWN', params: { kind: 'POSTS' } } });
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

  it('charges a deactivated leaver’s passes only until they left', async () => {
    const data = world();
    data.users = [{ ...(data.users[0] as object), isActive: false, deactivatedAt: instant('2026-12-01T10:00:00') }, data.users[1]];
    const { service: handover } = service(data);
    await expect(handover.preview(dto(), admin)).resolves.toMatchObject({ canRun: true });
  });
});
