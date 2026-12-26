import type { PrismaClient } from '@prisma/client';
import { readOtherSchoolHolds } from '../optimization/other-school-holds';
import { lessonQualificationFindings } from '../staffing/staffing-enforcement';
import { lunchRefusalOf } from './lesson-judge';
import { judgeTeacherChanges, type TeacherChange, type TeacherChangeLesson } from './teacher-change-judge';

jest.mock('../optimization/other-school-holds', () => ({ readOtherSchoolHolds: jest.fn() }));
jest.mock('../staffing/staffing-enforcement', () => ({ batchedQualificationSource: jest.fn(() => ({})), lessonQualificationFindings: jest.fn() }));
jest.mock('./lunch-break-reads', () => ({ readsOfTransaction: jest.fn(() => ({})) }));
jest.mock('./lesson-judge', () => ({
  ...jest.requireActual('./lesson-judge'),
  corridorOfYear: jest.fn(() => ({ corridor: true })),
  gradeNumberingOf: jest.fn(async () => 'NIOARIG'),
  lunchRefusalOf: jest.fn(),
}));

const FROM = 'from-teacher';
const TO = 'to-teacher';
const THIRD = 'third-teacher';

const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);
const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

const lesson = (id: string, over: Partial<TeacherChangeLesson> = {}): TeacherChangeLesson => ({
  id,
  dayOfWeek: 1,
  startTime: time('08:00'),
  endTime: time('09:00'),
  teacherId: FROM,
  coTeacherId: null,
  roomId: 'room',
  studentGroupId: 'group',
  subjectId: 'subject',
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  extraGroups: [],
  participants: [],
  ...(over as object),
}) as unknown as TeacherChangeLesson;

const change = (entry: TeacherChangeLesson, over: Partial<TeacherChange> = {}): TeacherChange => ({ lesson: entry, teacherId: TO, coTeacherId: entry.coTeacherId, from: day('2027-01-11'), ...over });

const findConflicts = jest.fn();
const readWholeDay = jest.fn(async () => []);
const shiftRows = jest.fn(async (): Promise<unknown[]> => []);
const otherRows = jest.fn(async (): Promise<unknown[]> => [
  { id: 'other', dayOfWeek: 1, startTime: time('08:30'), endTime: time('09:30'), recurrence: 'ODD_WEEKS', startDate: null, endDate: null, subject: { name: 'NO' }, studentGroup: { name: '8B' } },
]);
const tx = { supervisionShift: { findMany: shiftRows }, masterLesson: { findMany: otherRows } } as unknown as PrismaClient;
const world = { academicYearId: 'year', schoolId: 'school', basis: {}, year: { startDate: '2026-08-17', endDate: '2027-06-11' } } as never;

const judge = (changes: TeacherChange[], options?: { forWrite?: boolean }) => judgeTeacherChanges(tx, { findConflicts, readWholeDay } as never, world, changes, options);

beforeEach(() => {
  jest.clearAllMocks();
  findConflicts.mockResolvedValue([]);
  shiftRows.mockResolvedValue([]);
  jest.mocked(readOtherSchoolHolds).mockResolvedValue({ holds: [] });
  jest.mocked(lessonQualificationFindings).mockResolvedValue([]);
  jest.mocked(lunchRefusalOf).mockResolvedValue({ refusal: null, taken: null });
});

describe('the teacher’s questions of a change of teacher', () => {
  it('asks the clash rule about the new teacher alone, over the lesson’s weeks from the date, with the corridor', async () => {
    const odd = lesson('l1', { recurrence: 'ODD_WEEKS', endDate: day('2027-05-01') });
    await judge([change(odd)]);
    expect(findConflicts).toHaveBeenCalledWith(
      tx,
      {},
      { id: 'l1', academicYearId: 'year', studentGroupId: 'group', subjectId: 'subject' },
      { dayOfWeek: 1, startMinutes: 480, endMinutes: 540, teacherId: TO, coTeacherId: null, roomId: null, extraGroupIds: [], studentIds: [], recurrence: 'ODD_WEEKS', startDate: day('2027-01-11'), endDate: day('2027-05-01') },
      expect.objectContaining({ corridor: { corridor: true }, excludeIds: [], alongside: [] }),
    );
    expect(readWholeDay).toHaveBeenCalledWith(tx, 'year', 1);
  });

  it('keeps the teacher’s clashes and time away, names the other lesson, and leaves rooms and classes be', async () => {
    findConflicts.mockResolvedValue([
      { kind: 'TEACHER', message: 'The teacher is busy', masterLessonId: 'other' },
      { kind: 'TEACHER', message: 'The teacher cannot move in time', masterLessonId: 'other', corridorMinutes: 10 },
      { kind: 'ROOM', message: 'Room busy', masterLessonId: 'other' },
      { kind: 'GROUP', message: 'Group busy', masterLessonId: 'other' },
      { kind: 'AVAILABILITY', message: 'The teacher is unavailable' },
      { kind: 'AVAILABILITY', message: 'The room is unavailable' },
    ]);
    const [verdict] = await judge([change(lesson('l1'))]);
    const named = { subjectName: 'NO', groupName: '8B', dayOfWeek: 1, startTime: time('08:30'), endTime: time('09:30'), recurrence: 'ODD_WEEKS', startDate: null, endDate: null };
    expect(verdict).toEqual({ ok: false, obstacles: [{ kind: 'LESSON', other: named }, { kind: 'CHANGEOVER', minutes: 10, other: named }, { kind: 'UNAVAILABLE' }] });
  });

  it('judges in weekday and time order, and holds each lesson that goes against the next as the new teacher’s', async () => {
    const early = lesson('b', { startTime: time('08:00'), endTime: time('09:00') });
    const late = lesson('a', { startTime: time('10:00'), endTime: time('11:00') });
    const tuesday = lesson('c', { dayOfWeek: 2 });
    await judge([change(late), change(tuesday), change(early)]);
    expect(findConflicts.mock.calls.map((call) => call[2].id)).toEqual(['b', 'a', 'c']);
    expect(findConflicts.mock.calls[1]![4]).toMatchObject({ excludeIds: ['b'], alongside: [expect.objectContaining({ id: 'b', teacherId: TO, startDate: day('2027-01-11') })] });
    // Tuesday holds nothing of Monday's.
    expect(findConflicts.mock.calls[2]![4]).toMatchObject({ excludeIds: [], alongside: [] });
  });

  it('does not hold a lesson that stays against the next', async () => {
    findConflicts.mockImplementation(async (_tx, _basis, asked: { id: string }) => (asked.id === 'b' ? [{ kind: 'TEACHER', message: 'The teacher is busy' }] : []));
    await judge([change(lesson('b')), change(lesson('a', { startTime: time('10:00'), endTime: time('11:00') }))]);
    expect(findConflicts.mock.calls[1]![4]).toMatchObject({ excludeIds: [], alongside: [] });
  });

  it('holds nothing of a parked lesson against the next', async () => {
    await judge([change(lesson('a'), { parked: true }), change(lesson('b', { startTime: time('10:00'), endTime: time('11:00') }))]);
    expect(findConflicts).toHaveBeenCalledTimes(1);
    expect(findConflicts.mock.calls[0]![4]).toMatchObject({ excludeIds: [], alongside: [] });
  });

  it('says a rastvakt of the new teacher at the lesson’s time, in weeks that meet', async () => {
    const shift = (over: object) => ({ userId: TO, dayOfWeek: 1, startTime: time('08:50'), endTime: time('09:10'), validFrom: null, validTo: null, area: { name: 'Gården' }, ...over });
    shiftRows.mockResolvedValue([shift({})]);
    const [met] = await judge([change(lesson('l1'))]);
    expect(met).toEqual({ ok: false, obstacles: [{ kind: 'SUPERVISION', areaName: 'Gården', dayOfWeek: 1, startTime: time('08:50'), endTime: time('09:10'), validFrom: null, validTo: null }] });
    for (const apart of [shift({ dayOfWeek: 2 }), shift({ startTime: time('09:00') }), shift({ validFrom: day('2027-06-01') }), shift({ validTo: day('2027-01-04') }), shift({ userId: THIRD })]) {
      shiftRows.mockResolvedValue([apart]);
      const [verdict] = await judge([change(lesson('l1', { endDate: day('2027-03-26') }))]);
      expect(verdict!.ok).toBe(true);
    }
  });

  it('says another school’s hold on the new teacher at the lesson’s time', async () => {
    const hold = (over: object) => ({ holdId: 'h', kind: 'TEACHER_BUSY', resourceKind: 'TEACHER', resourceId: TO, dayOfWeek: 1, startTime: '08:30:00', endTime: '09:30:00', schools: ['Andra skolan'], ...over });
    jest.mocked(readOtherSchoolHolds).mockResolvedValue({ holds: [hold({})] as never });
    const [met] = await judge([change(lesson('l1'))]);
    expect(met).toEqual({ ok: false, obstacles: [{ kind: 'OTHER_SCHOOL', schools: ['Andra skolan'], dayOfWeek: 1, startTime: '08:30', endTime: '09:30' }] });
    for (const apart of [hold({ dayOfWeek: 2 }), hold({ startTime: '09:00:00', endTime: '10:00:00' }), hold({ startTime: '07:00:00', endTime: '08:00:00' }), hold({ resourceId: THIRD }), hold({ resourceKind: 'ROOM' })]) {
      jest.mocked(readOtherSchoolHolds).mockResolvedValue({ holds: [apart] as never });
      const [verdict] = await judge([change(lesson('l1'))]);
      expect(verdict!.ok).toBe(true);
    }
  });

  it('refuses a lesson on behörighet Vägra and not on Varna, a parked one too, which is asked nothing else', async () => {
    jest.mocked(lessonQualificationFindings).mockResolvedValue([{ code: 'STAFF_TEACHER_NOT_QUALIFIED', mode: 'WARN', userId: TO, params: {} } as never]);
    const [warned] = await judge([change(lesson('l1'))]);
    expect(warned).toEqual({ ok: true, obstacles: [] });
    jest.mocked(lessonQualificationFindings).mockResolvedValue([{ code: 'STAFF_TEACHER_NOT_QUALIFIED', mode: 'REFUSE', userId: TO, params: { role: 'TEACHER' } } as never]);
    findConflicts.mockClear();
    const [parked] = await judge([change(lesson('l1'), { parked: true })]);
    expect(parked).toEqual({ ok: false, obstacles: [{ kind: 'NOT_QUALIFIED', params: { role: 'TEACHER' } }] });
    expect(findConflicts).not.toHaveBeenCalled();
    expect(readWholeDay).toHaveBeenCalledTimes(1);
  });

  it('asks behörighet of the teachers who are new, in their place, with the pupils and groups of the lesson', async () => {
    const held = lesson('l1', { coTeacherId: THIRD, extraGroups: [{ studentGroupId: 'extra' }], participants: [{ studentId: 'pupil' }] });
    await judge([change(held, { teacherId: FROM, coTeacherId: TO })]);
    expect(jest.mocked(lessonQualificationFindings).mock.calls[0]![1]).toMatchObject({ groupIds: ['group', 'extra'], studentIds: ['pupil'], assignees: [{ userId: TO, role: 'CO_TEACHER' }] });
  });

  it('tells the break a lock takes, and refuses nothing for it', async () => {
    jest.mocked(lunchRefusalOf)
      .mockResolvedValueOnce({ refusal: { reason: 'LUNCH', params: { group: '7A' } }, taken: null })
      .mockResolvedValueOnce({ refusal: null, taken: { group: '8B' } });
    const first = lesson('a');
    const second = lesson('b', { startTime: time('10:00'), endTime: time('11:00') });
    const verdicts = await judge([change(first, { locks: true }), change(second, { locks: true }), change(lesson('c', { dayOfWeek: 2 }))], { forWrite: true });
    expect(verdicts.map((verdict) => [verdict.ok, verdict.lunchTaken])).toEqual([[true, { group: '7A' }], [true, { group: '8B' }], [true, undefined]]);
    expect(lunchRefusalOf).toHaveBeenCalledTimes(2);
    // The lesson as it stands now, held to the ones locked before it that weekday, with the rows locked in id order when it is a write.
    expect(jest.mocked(lunchRefusalOf).mock.calls[1]![2]).toMatchObject({ locks: true, excludeIds: ['a'], alongside: [expect.objectContaining({ id: 'a' })], stands: { teacherId: FROM, startMinutes: 600 } });
    expect(jest.mocked(lunchRefusalOf).mock.calls[1]![3]).toMatchObject({ forWrite: true, lockRows: ['a', 'b', 'c'] });
  });

  it('asks nothing of a lesson the new teacher is on already', async () => {
    const [verdict] = await judge([change(lesson('l1', { coTeacherId: TO }), { teacherId: TO, coTeacherId: null })]);
    expect(verdict).toEqual({ ok: true, obstacles: [] });
    expect(findConflicts).not.toHaveBeenCalled();
    expect(readOtherSchoolHolds).not.toHaveBeenCalled();
    expect(shiftRows).not.toHaveBeenCalled();
    expect(otherRows).not.toHaveBeenCalled();
  });
});
