import { Prisma } from '@prisma/client';
import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { PrismaService } from '../database/prisma.service';
import type { CoverService } from './cover.service';
import { basisOf, CoverSuggestionsService } from './cover-suggestions.service';
import * as dayStore from './day-apply-store';
import * as coverRank from './cover-rank';
import { attendanceSpan } from '../staffing/staffing-enforcement';
import { yearTargetMinutesPerWeek } from '../staffing/teacher-load';

jest.mock('../staffing/staffing-enforcement', () => ({
  ...jest.requireActual('../staffing/staffing-enforcement'),
  attendanceSpan: jest.fn().mockResolvedValue({ min: 7, max: 7 }),
}));

const D = '2026-10-14';
const LESSON = '44444444-4444-4444-8444-444444444444';
const ABSENCE = '55555555-5555-4555-8555-555555555555';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const S = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const P = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const BUSY = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const START = new Date('2026-10-14T08:00:00.000Z'); // 10:00 Stockholm
const END = new Date('2026-10-14T09:00:00.000Z');
const NOW = new Date('2026-10-14T05:00:00.000Z');

describe('CoverSuggestionsService', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let cover: { now: jest.Mock; write: jest.Mock; decideInTransaction: jest.Mock; afterCommit: jest.Mock; tellWithin: jest.Mock };
  let service: CoverSuggestionsService;

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    cover = {
      now: jest.fn().mockReturnValue(NOW),
      write: jest.fn((_user, body: (client: unknown) => unknown) => Promise.resolve(body(tx))),
      decideInTransaction: jest.fn().mockResolvedValue({ lessonIds: [LESSON], dates: [D], notices: [], classNotices: [], warnings: [] }),
      afterCommit: jest.fn().mockResolvedValue({ unnotified: [] }),
      tellWithin: jest.fn().mockResolvedValue(undefined),
    };
    service = new CoverSuggestionsService(prisma as unknown as PrismaService, cover as unknown as CoverService);

    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    tx.academicYear.findFirst.mockResolvedValue({
      id: 'year',
      isActive: true,
      predecessorId: null,
      startDate: new Date('2026-08-17T00:00:00.000Z'),
      endDate: new Date('2027-06-11T00:00:00.000Z'),
    });
    tx.calendarLesson.findMany.mockImplementation((query: { where: { id?: unknown; date?: unknown } }) =>
      Promise.resolve(
        query.where.id
          ? [
              {
                id: LESSON,
                schoolId: 'school',
                date: new Date(`${D}T00:00:00.000Z`),
                startsAt: START,
                endsAt: END,
                subjectId: 'ma',
                studentGroupId: '7a',
                teachers: [{ teacherId: A }],
                extraGroups: [],
                participants: [],
              },
            ]
          : [{ id: LESSON, startsAt: START, endsAt: END, status: 'SCHEDULED', teachers: [{ teacherId: A, role: 'LEAD' }] }],
      ),
    );
    tx.user.findMany.mockResolvedValue([
      { id: A, role: 'TEACHER', isActive: true },
      { id: BUSY, role: 'TEACHER', isActive: true },
      { id: P, role: 'TEACHER', isActive: true },
      { id: S, role: 'TEACHER', isActive: true },
    ]);
    tx.calendarLessonTeacher.findMany.mockImplementation((query: { where: { teacherId?: unknown; role?: string } }) => {
      if (query.where.teacherId) {
        return Promise.resolve([
          { teacherId: A, calendarLesson: { id: LESSON, date: new Date(`${D}T00:00:00Z`), startsAt: START, endsAt: END, status: 'SCHEDULED', studentGroupId: '7a', subjectId: 'ma' } },
          { teacherId: BUSY, calendarLesson: { id: 'other', date: new Date(`${D}T00:00:00Z`), startsAt: START, endsAt: END, status: 'SCHEDULED', studentGroupId: '8a', subjectId: 'sv' } },
          { teacherId: S, calendarLesson: { id: 'early', date: new Date(`${D}T00:00:00Z`), startsAt: new Date('2026-10-14T06:00:00Z'), endsAt: new Date('2026-10-14T07:00:00Z'), status: 'SCHEDULED', studentGroupId: '8a', subjectId: 'ma' } },
        ]);
      }
      if (query.where.role === 'SUBSTITUTE') {
        return Promise.resolve([{ teacherId: S, calendarLesson: { date: new Date(`${D}T00:00:00Z`), startsAt: START, endsAt: END } }]);
      }
      return Promise.resolve([{ teacherId: S, calendarLesson: { startsAt: START, endsAt: END } }]);
    });
    tx.teacherAbsence.findMany.mockResolvedValue([
      { id: ABSENCE, userId: A, startsAt: new Date('2026-10-13T22:00:00Z'), endsAt: new Date('2026-10-14T22:00:00Z') },
    ]);
    tx.substitutePoolMember.findMany.mockResolvedValue([{ userId: P }]);
    tx.substituteAvailability.findMany.mockResolvedValue([
      { userId: P, startTime: new Date('1970-01-01T08:00:00Z'), endTime: new Date('1970-01-01T16:00:00Z') },
    ]);
    tx.teacherEmployment.findMany.mockResolvedValue([
      { userId: S, employmentPercent: 100, reductionPercent: 0, contractKind: 'FERIE', teachingTargetMinutesPerWeek: 900, signature: null },
    ]);
    tx.teacherSubjectQualification.findMany.mockResolvedValue([
      { userId: S, subjectId: 'ma', minGradeLevel: 7, maxGradeLevel: 9, kind: 'LEGITIMATION', validFrom: null, validTo: null },
    ]);
    tx.teachingRequirement.findMany.mockResolvedValue([{ teacherId: S, coTeacherId: null, studentGroupId: '7a', subjectId: 'ma' }]);
    tx.teacherDuty.findMany.mockResolvedValue([]);
    tx.staffingPolicy.findUnique.mockResolvedValue({ fullTimeTeachingMinutesPerWeek: 900, overAllocationTolerancePercent: 10 });
    tx.coverSettings.findUnique.mockResolvedValue({ poolPreference: 'LAST_RESORT' });
    tx.subject.findMany.mockResolvedValue([{ id: 'ma', name: 'Matematik' }]);
    tx.studentGroup.findMany.mockResolvedValue([{ id: '7a', name: '7A' }]);
  });

  describe('a post that changes during the year', () => {
    const period = (validFrom: string, teachingTargetMinutesPerWeek: number) => ({
      userId: S,
      validFrom: new Date(`${validFrom}T00:00:00Z`),
      validTo: null,
      employmentPercent: 50,
      reductionPercent: 0,
      teachingTargetMinutesPerWeek,
    });

    it('judges the lesson’s week by the post in force on its Monday: a period from then sets the target', async () => {
      // From Monday 12 October, a post with an own target of 30: 60 this week and the cover's 60 are over it.
      tx.teacherEmploymentPeriod.findMany.mockResolvedValue([period('2026-10-12', 30)]);
      const s = (await service.candidates(LESSON, testUser())).candidates.find((c) => c.userId === S)!;
      expect(s.load).toEqual({ weekMinutes: 60, targetMinutes: 30 });
      expect(s.reasons.map((r) => r.code)).toContain('OVER_TARGET');
      expect(tx.teacherEmploymentPeriod.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ academicYearId: expect.any(String) }) }),
      );
    });

    it("states a changing post by the year's target to a reader without HR-läs, as the load report does (Roller i skolan)", async () => {
      tx.teacherEmploymentPeriod.findMany.mockResolvedValue([period('2026-10-12', 30)]);
      // Two weeks' break in the spring: the year weighs teaching weeks, as the report does.
      tx.schoolBreak.findMany.mockResolvedValue([
        { startDate: new Date('2027-02-15T00:00:00Z'), endDate: new Date('2027-02-26T00:00:00Z'), minGradeLevel: null, maxGradeLevel: null },
      ]);
      const planner = testUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false });
      const yearOf = (closures: { startDate: string; endDate: string }[]) =>
        yearTargetMinutesPerWeek(
          {
            year: { startDate: '2026-08-17', endDate: '2027-06-11' },
            closures,
            requirements: [],
            duties: [],
            policy: { fullTimeTeachingMinutesPerWeek: 900, overAllocationTolerancePercent: 10, fullTimeRegulatedHoursPerYear: 1360, workDaysPerYear: 194, qualificationMode: 'WARN' },
          },
          {
            userId: S,
            employmentPercent: 100,
            reductionPercent: 0,
            contractKind: 'FERIE',
            teachingTargetMinutesPerWeek: 900,
            signature: null,
            periods: [{ validFrom: '2026-10-12', validTo: null, employmentPercent: 50, reductionPercent: 0, teachingTargetMinutesPerWeek: 30 }],
          },
        )!;
      const year = yearOf([{ startDate: '2027-02-15', endDate: '2027-02-26' }]);
      // The year lies between the autumn's 900 and the period's 30: not the week's.
      expect(year).toBeGreaterThan(30);
      expect(year).toBeLessThan(900);
      expect(year).not.toBe(yearOf([]));

      const s = (await service.candidates(LESSON, planner)).candidates.find((c) => c.userId === S)!;
      expect(s.load).toEqual({ weekMinutes: 60, targetMinutes: year });
      // The reason's minutes are read off the year's target as well, not the week's 30.
      expect(s.reasons.find((r) => r.code === 'UNDER_TARGET')?.params).toEqual({ minutes: year - 60 });
      expect(s.reasons.map((r) => r.code)).not.toContain('OVER_TARGET');

      // With HR-läs the week's period, as for a full administrator, and the
      // breaks are read only for the masked reader.
      tx.schoolBreak.findMany.mockClear();
      const withHr = (await service.candidates(LESSON, { ...planner, hrRead: true })).candidates.find((c) => c.userId === S)!;
      expect(withHr.load).toEqual({ weekMinutes: 60, targetMinutes: 30 });
      expect(tx.schoolBreak.findMany).not.toHaveBeenCalled();
    });

    it('leaves a week to the post it began with when a period starts mid-week, as the load report does', async () => {
      // From Wednesday 14 October, the lesson's own day: its week's Monday is still the post's own 900.
      tx.teacherEmploymentPeriod.findMany.mockResolvedValue([period('2026-10-14', 30)]);
      const s = (await service.candidates(LESSON, testUser())).candidates.find((c) => c.userId === S)!;
      expect(s.load).toEqual({ weekMinutes: 60, targetMinutes: 900 });
      expect(s.reasons.map((r) => r.code)).toContain('UNDER_TARGET');
    });
  });

  describe('behörighet som i ett annat ämne (Subjects.qualificationSubjectId)', () => {
    it('ranks a teacher who holds only the source subject as behörig for the lesson’s subject, with the source row’s kind', async () => {
      // The lesson is in "ma", which takes its behörighet from "mate"; S holds "mate" alone.
      tx.subject.findMany.mockImplementation((query: { where?: { qualificationSubjectId?: unknown } }) =>
        Promise.resolve(
          query.where?.qualificationSubjectId
            ? [{ id: 'ma', qualificationSubjectId: 'mate' }]
            : [{ id: 'ma', name: 'Matematik' }],
        ),
      );
      tx.teacherSubjectQualification.findMany.mockResolvedValue([
        { userId: S, subjectId: 'mate', minGradeLevel: 7, maxGradeLevel: 9, kind: 'LEGITIMATION', validFrom: null, validTo: null },
      ]);

      const answer = await service.candidates(LESSON, testUser());

      expect(tx.teacherSubjectQualification.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { subjectId: { in: ['ma', 'mate'] } } }),
      );
      const s = answer.candidates.find((c) => c.userId === S)!;
      expect(s.qualificationKind).toBe('LEGITIMATION');
      expect(s.reasons.find((r) => r.code === 'QUAL_LEGITIMATION')?.params).toEqual({ subject: 'Matematik', grades: '7' });
    });

    it('keeps the source row’s årskurser: a 1–3 row of the source does not make S behörig for an åk 7 lesson', async () => {
      tx.subject.findMany.mockImplementation((query: { where?: { qualificationSubjectId?: unknown } }) =>
        Promise.resolve(
          query.where?.qualificationSubjectId
            ? [{ id: 'ma', qualificationSubjectId: 'mate' }]
            : [{ id: 'ma', name: 'Matematik' }],
        ),
      );
      tx.teacherSubjectQualification.findMany.mockResolvedValue([
        { userId: S, subjectId: 'mate', minGradeLevel: 1, maxGradeLevel: 3, kind: 'LEGITIMATION', validFrom: null, validTo: null },
      ]);

      const s = (await service.candidates(LESSON, testUser())).candidates.find((c) => c.userId === S)!;

      expect(s.qualificationKind).toBeNull();
    });

    it('without a pointer, a row of another subject makes nobody behörig, as it always did', async () => {
      tx.teacherSubjectQualification.findMany.mockResolvedValue([
        { userId: S, subjectId: 'mate', minGradeLevel: 7, maxGradeLevel: 9, kind: 'LEGITIMATION', validFrom: null, validTo: null },
      ]);

      const s = (await service.candidates(LESSON, testUser())).candidates.find((c) => c.userId === S)!;

      expect(s.qualificationKind).toBeNull();
    });
  });

  it('candidates: the hard rules exclude with their codes; the rest ranked with reasons, behörig colleague before the pool', async () => {
    const answer = await service.candidates(LESSON, testUser());
    expect(answer.excluded).toEqual([
      { userId: A, codes: [{ code: 'ON_LESSON', params: {} }, { code: 'ABSENT', params: {} }] },
      { userId: BUSY, codes: [{ code: 'BUSY_LESSON', params: { lessonId: 'other' } }] },
    ]);
    expect(answer.candidates.map((c) => [c.userId, c.kind, c.qualificationKind])).toEqual([
      [S, 'STAFF', 'LEGITIMATION'],
      [P, 'POOL', null],
    ]);
    const s = answer.candidates[0]!;
    expect(s.reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(['QUAL_LEGITIMATION', 'TEACHES_GROUP_SUBJECT', 'ON_SITE', 'COUNTER_WEEK', 'UNDER_TARGET']),
    );
    expect(s.reasons.find((r) => r.code === 'QUAL_LEGITIMATION')?.params).toEqual({ subject: 'Matematik', grades: '7' });
    expect(s.counter).toEqual({ weekLessons: 1, termLessons: 1 });
    expect(s.load).toEqual({ weekMinutes: 60, targetMinutes: 900 });
    expect(answer.candidates[1]!.reasons.map((r) => r.code)).toContain('POOL_LAST');
    // The constraints and the absences are read without their free text and reasons.
    expect(tx.availabilityConstraint.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: { id: true, userId: true, startTime: true, endTime: true, type: true } }),
    );
    expect(tx.teacherAbsence.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: { userId: true, startsAt: true, endsAt: true } }),
    );
  });

  it('candidates: a shared teacher who is at another school then is excluded, by the school’s name alone', async () => {
    tx.$queryRaw.mockImplementation(async (statement: unknown) =>
      ((statement as { strings?: string[] }).strings ?? []).join('?').includes('app.shared_teacher_day(')
        ? [{ date: D, teacher_id: S, school: 'Norraskolan', start_time: new Date('1970-01-01T00:00:00Z'), end_time: new Date('1970-01-01T23:00:00Z'), travel_minutes: null }]
        : [],
    );
    const answer = await service.candidates(LESSON, testUser());
    expect(answer.excluded).toContainEqual({ userId: S, codes: [{ code: 'OTHER_SCHOOL', params: { schools: 'Norraskolan' } }] });
    expect(answer.candidates.map((c) => c.userId)).toEqual([P]);
  });

  it('candidates record each candidate’s load and counter as EMPLOYMENT and the absent one as STAFF_ABSENCES, never one busy elsewhere', async () => {
    await service.candidates(LESSON, testUser({ channel: 'WEB' }));
    // A is excluded as ABSENT (and on the lesson); BUSY only for another lesson, the timetable's.
    expect(recordedReads(tx)).toEqual([
      { kind: 'EMPLOYMENT', channel: 'WEB', ids: [S, P] },
      { kind: 'STAFF_ABSENCES', channel: 'WEB', ids: [A] },
    ]);
  });

  it('candidates: a colleague whose own lesson then is cancelled is free and on site; one cancelled for an activity is ranked down, not up', async () => {
    const cancelled = (cancelCause: string) =>
      tx.calendarLessonTeacher.findMany.mockImplementation((query: { where: { teacherId?: unknown; role?: string } }) =>
        Promise.resolve(
          query.where.teacherId
            ? [
                { teacherId: A, calendarLesson: { id: LESSON, date: new Date(`${D}T00:00:00Z`), startsAt: START, endsAt: END, status: 'SCHEDULED', cancelCause: null, studentGroupId: '7a', subjectId: 'ma' } },
                { teacherId: BUSY, calendarLesson: { id: 'other', date: new Date(`${D}T00:00:00Z`), startsAt: START, endsAt: END, status: 'CANCELLED', cancelCause, studentGroupId: '8a', subjectId: 'sv' } },
              ]
            : [],
        ),
      );
    tx.studentGroup.findMany.mockResolvedValue([{ id: '7a', name: '7A' }, { id: '8a', name: '8A' }]);

    cancelled('MANUAL');
    const freed = (await service.candidates(LESSON, testUser())).candidates.find((c) => c.userId === BUSY)!;
    expect(freed.reasons.map((r) => r.code)).toEqual(expect.arrayContaining(['ON_SITE', 'RELEASED']));
    expect(freed.reasons.map((r) => r.code)).not.toContain('NOT_ON_SITE');

    cancelled('EVENT');
    const away = (await service.candidates(LESSON, testUser())).candidates.find((c) => c.userId === BUSY)!;
    expect(away.reasons.find((r) => r.code === 'AT_EVENT')).toEqual({ code: 'AT_EVENT', params: { group: '8A' }, points: -20 });
    expect(away.reasons.map((r) => r.code)).not.toContain('RELEASED');
  });

  it('candidates: a colleague whose lesson before ends at the other site too close to the cover is told so, and still offered', async () => {
    const NORRA = '10000000-0000-4000-8000-0000000000c1';
    const SODRA = '20000000-0000-4000-8000-0000000000c2';
    // The cover is in a room on Södra; S's own lesson before it, on Norra, ends at 09:55 Stockholm.
    tx.calendarLesson.findMany.mockImplementation((query: { where: { id?: unknown } }) =>
      Promise.resolve(
        query.where.id
          ? [{ id: LESSON, schoolId: 'school', date: new Date(`${D}T00:00:00.000Z`), startsAt: START, endsAt: END, subjectId: 'ma',
               studentGroupId: '7a', roomId: 'room-s', teachers: [{ teacherId: A }], extraGroups: [], participants: [] }]
          : [{ id: LESSON, startsAt: START, endsAt: END, status: 'SCHEDULED', teachers: [{ teacherId: A, role: 'LEAD' }] }],
      ),
    );
    tx.calendarLessonTeacher.findMany.mockImplementation((query: { where: { teacherId?: unknown } }) =>
      Promise.resolve(
        query.where.teacherId
          ? [
              { teacherId: A, calendarLesson: { id: LESSON, date: new Date(`${D}T00:00:00Z`), startsAt: START, endsAt: END, status: 'SCHEDULED', studentGroupId: '7a', subjectId: 'ma', roomId: 'room-s' } },
              { teacherId: S, calendarLesson: { id: 'early', date: new Date(`${D}T00:00:00Z`), startsAt: new Date('2026-10-14T07:00:00Z'), endsAt: new Date('2026-10-14T07:55:00Z'), status: 'SCHEDULED', studentGroupId: '8a', subjectId: 'ma', roomId: 'room-n' } },
            ]
          : [],
      ),
    );
    tx.siteTravelTime.findMany.mockResolvedValue([{ siteAId: NORRA, siteBId: SODRA, minutes: 15 }]);
    tx.site.findMany.mockResolvedValue([{ id: NORRA, name: 'Norra' }, { id: SODRA, name: 'Södra' }]);
    tx.room.findMany.mockResolvedValue([{ id: 'room-n', siteId: NORRA }, { id: 'room-s', siteId: SODRA }]);

    const s = (await service.candidates(LESSON, testUser())).candidates.find((c) => c.userId === S)!;
    expect(s.reasons[0]).toEqual({ code: 'TRAVEL_TOO_SHORT', params: { from: 'Norra', to: 'Södra', minutes: 15, gap: 5 }, points: -20 });

    // The same day with the pair given no figure: nothing is known, and nothing is said.
    tx.siteTravelTime.findMany.mockResolvedValue([]);
    const unknown = (await service.candidates(LESSON, testUser())).candidates.find((c) => c.userId === S)!;
    expect(unknown.reasons.map((r) => r.code)).not.toContain('TRAVEL_TOO_SHORT');
  });

  it('candidates: the class’s mentor is the one holding the mentorskap on the lesson’s day, not one whose Till has passed', async () => {
    // 2026-10-14: S was 7A's mentor until 2026-09-30, a mentorship that names
    // nobody that day; from 2026-10-01 it is S again under a new uppdrag.
    const mentorship = (validFrom: string | null, validTo: string | null) => ({
      userId: S,
      studentGroupId: '7a',
      validFrom: validFrom ? new Date(`${validFrom}T00:00:00Z`) : null,
      validTo: validTo ? new Date(`${validTo}T00:00:00Z`) : null,
    });
    const reasonsOfS = async () =>
      (await service.candidates(LESSON, testUser())).candidates.find((c) => c.userId === S)!.reasons.map((r) => r.code);

    tx.teacherDuty.findMany.mockResolvedValue([mentorship(null, '2026-09-30')]);
    expect(await reasonsOfS()).not.toContain('MENTOR');
    tx.teacherDuty.findMany.mockResolvedValue([mentorship('2026-10-14', null)]);
    expect(await reasonsOfS()).toContain('MENTOR');
    tx.teacherDuty.findMany.mockResolvedValue([mentorship(null, null)]);
    expect(await reasonsOfS()).toContain('MENTOR');
    expect(tx.teacherDuty.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ select: { userId: true, studentGroupId: true, validFrom: true, validTo: true } }),
    );
  });

  describe('Lärarens dag', () => {
    const planner = (hrRead: boolean) => testUser({ adminProfile: 'SCHEMALAGGARE', hrRead, channel: 'WEB' });
    const isWeek = (query: { where: { teacherId?: unknown; calendarLesson?: { status?: unknown } } }) =>
      Boolean(query.where.teacherId && query.where.calendarLesson?.status);
    const rule = (userId: string, extra: Record<string, unknown>) => ({
      userId,
      lunchMinutes: null,
      lunchStartTime: null,
      lunchEndTime: null,
      minDailyRestMinutes: null,
      maxTeachingMinutesPerDay: null,
      preferredFreeDayOfWeek: null,
      ...extra,
    });
    /** S's post, with the limits it is given: the days and the limit for teaching in a row are the post's. */
    const postWith = (extra: Record<string, unknown>) =>
      tx.teacherEmployment.findMany.mockResolvedValue([
        { userId: S, employmentPercent: 100, reductionPercent: 0, contractKind: 'FERIE', teachingTargetMinutesPerWeek: 900, signature: null, ...extra },
      ]);
    /** S's post allows one teaching day a week, and S taught on Monday: the lesson's Wednesday would be a second. */
    const oneDayPost = () => {
      tx.teacherEmployment.findMany.mockResolvedValue([
        { userId: S, employmentPercent: 20, reductionPercent: 0, contractKind: 'FERIE', teachingTargetMinutesPerWeek: 900, signature: null, maxTeachingDaysPerWeek: 1 },
      ]);
      const dayRows = tx.calendarLessonTeacher.findMany.getMockImplementation()!;
      tx.calendarLessonTeacher.findMany.mockImplementation((query: Parameters<typeof isWeek>[0]) =>
        isWeek(query) ? Promise.resolve([{ teacherId: S, calendarLesson: { date: new Date('2026-10-12T00:00:00Z') } }]) : dayRows(query),
      );
    };
    const codesOf = (answer: { excluded: { userId: string; codes: unknown[] }[] }, userId: string) =>
      answer.excluded.find((entry) => entry.userId === userId)?.codes;

    it('the deltid in days excludes with its figure for a reader with HR-läs and without it for one without; logged as the post either way', async () => {
      oneDayPost();
      const full = await service.candidates(LESSON, testUser({ channel: 'WEB' }));
      expect(codesOf(full, S)).toEqual([{ code: 'WORK_DAYS', params: { days: 1 } }]);
      expect(full.candidates.map((c) => c.userId)).toEqual([P]);
      expect(recordedReads(tx)).toEqual([
        { kind: 'EMPLOYMENT', channel: 'WEB', ids: [P, S] },
        { kind: 'STAFF_ABSENCES', channel: 'WEB', ids: [A] },
      ]);

      tx.$executeRaw.mockClear();
      const hidden = await service.candidates(LESSON, planner(false));
      expect(codesOf(hidden, S)).toEqual([{ code: 'WORK_DAYS_HIDDEN', params: {} }]);
      expect(JSON.stringify(hidden)).not.toContain('"days"');
      // The same verdict, and the same read of S's post behind it.
      expect(hidden.candidates.map((c) => c.userId)).toEqual([P]);
      expect(recordedReads(tx)[0]).toEqual({ kind: 'EMPLOYMENT', channel: 'WEB', ids: [P, S] });

      expect(codesOf(await service.candidates(LESSON, planner(true)), S)).toEqual([{ code: 'WORK_DAYS', params: { days: 1 } }]);
      // The week asked of S alone, the one post with a limit.
      expect(tx.calendarLessonTeacher.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ teacherId: { in: [S] } }) }),
      );
    });

    it('a school whose posts set no limit asks no week', async () => {
      await service.candidates(LESSON, testUser());
      expect(tx.calendarLessonTeacher.findMany.mock.calls.filter(([query]) => isWeek(query))).toEqual([]);
    });

    it('the daily cap excludes with its minutes for every reader (staff read the work rule) and is not logged', async () => {
      // S's 08:00 lesson and the cover are 120 minutes; the cap is 90.
      tx.teacherWorkRule.findMany.mockResolvedValue([rule(S, { maxTeachingMinutesPerDay: 90 })]);
      const answer = await service.candidates(LESSON, planner(false));
      expect(codesOf(answer, S)).toEqual([{ code: 'DAILY_CAP', params: { minutes: 90 } }]);
      expect(recordedReads(tx)[0]).toEqual({ kind: 'EMPLOYMENT', channel: 'WEB', ids: [P] });
    });

    it('the limit for teaching in a row excludes with its figures for a reader with HR-läs, and a break the gap makes lets the day through', async () => {
      // S's 08:00 lesson ends an hour before the cover (10:00–11:00): 180 minutes if no break comes between.
      const answerWith = (max: number, pause: number) => {
        postWith({ maxConsecutiveTeachingMinutes: max, consecutiveBreakMinutes: pause });
        return service.candidates(LESSON, planner(true));
      };
      const answer = await answerWith(120, 90);
      expect(codesOf(answer, S)).toEqual([{ code: 'CONSECUTIVE_TEACHING', params: { minutes: 120, breakMinutes: 90 } }]);
      expect(answer.candidates.map((c) => c.userId)).toEqual([P]);
      // The limit is the post's: S's post was read for the answer, whoever is shown the figures.
      expect(recordedReads(tx)[0]).toEqual({ kind: 'EMPLOYMENT', channel: 'WEB', ids: [P, S] });
      // An hour free is exactly a break, and 180 minutes are exactly the limit.
      for (const [max, pause] of [[120, 60], [180, 90]] as const) {
        tx.$executeRaw.mockClear();
        const fine = await answerWith(max, pause);
        expect(codesOf(fine, S)).toBeUndefined();
        expect(fine.candidates.map((c) => c.userId)).toContain(S);
        // Candidates are read for their counters (EMPLOYMENT) as before; nobody is added for the limit.
        expect(recordedReads(tx)[0]).toEqual({ kind: 'EMPLOYMENT', channel: 'WEB', ids: [S, P] });
      }
    });

    it('the limit for teaching in a row, the post’s, is worded without its figures for a reader without HR-läs, the same verdict, and logged as the post', async () => {
      postWith({ maxConsecutiveTeachingMinutes: 137, consecutiveBreakMinutes: 97 });
      tx.teacherWorkRule.findMany.mockResolvedValue([rule(S, { maxTeachingMinutesPerDay: 600 })]);
      // A cap of 600 and a 137-minute stretch with 97 minutes to rest: the 180 minutes in a row are over the stretch only.
      const hidden = await service.candidates(LESSON, planner(false));
      expect(codesOf(hidden, S)).toEqual([{ code: 'CONSECUTIVE_TEACHING_HIDDEN', params: {} }]);
      expect(hidden.candidates.map((c) => c.userId)).toEqual([P]);
      // Not one figure of the limit anywhere in what the reader was told.
      expect(JSON.stringify(hidden)).not.toMatch(/137|\b97\b|breakMinutes|CONSECUTIVE_TEACHING"/);
      expect(recordedReads(tx)[0]).toEqual({ kind: 'EMPLOYMENT', channel: 'WEB', ids: [P, S] });

      tx.$executeRaw.mockClear();
      const shown = await service.candidates(LESSON, planner(true));
      expect(codesOf(shown, S)).toEqual([{ code: 'CONSECUTIVE_TEACHING', params: { minutes: 137, breakMinutes: 97 } }]);
      expect(shown.candidates.map((c) => c.userId)).toEqual([P]);
      expect(recordedReads(tx)[0]).toEqual({ kind: 'EMPLOYMENT', channel: 'WEB', ids: [P, S] });
    });

    it('the days and the stretch together are one read of the post, and each hidden code stands on its own', async () => {
      oneDayPost();
      tx.teacherEmployment.findMany.mockResolvedValue([
        {
          userId: S,
          employmentPercent: 20,
          reductionPercent: 0,
          contractKind: 'FERIE',
          teachingTargetMinutesPerWeek: 900,
          signature: null,
          maxTeachingDaysPerWeek: 1,
          maxConsecutiveTeachingMinutes: 120,
          consecutiveBreakMinutes: 90,
        },
      ]);
      const hidden = await service.candidates(LESSON, planner(false));
      expect(codesOf(hidden, S)).toEqual([
        { code: 'CONSECUTIVE_TEACHING_HIDDEN', params: {} },
        { code: 'WORK_DAYS_HIDDEN', params: {} },
      ]);
      expect(recordedReads(tx)[0]).toEqual({ kind: 'EMPLOYMENT', channel: 'WEB', ids: [P, S] });
    });

    it('the limit is read from the post, not the work rule: the post’s statement carries the two columns, the work rule’s does not', async () => {
      await service.candidates(LESSON, testUser());
      expect(tx.teacherWorkRule.findMany).toHaveBeenCalledTimes(1);
      const ruleSelect = tx.teacherWorkRule.findMany.mock.calls[0][0].select;
      expect(ruleSelect).not.toHaveProperty('maxConsecutiveTeachingMinutes');
      expect(ruleSelect).not.toHaveProperty('consecutiveBreakMinutes');
      expect(tx.teacherEmployment.findMany).toHaveBeenCalledTimes(1);
      expect(tx.teacherEmployment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({ maxConsecutiveTeachingMinutes: true, consecutiveBreakMinutes: true }),
        }),
      );
      // Skolregler's switch for the generator is no part of it.
      expect(Object.keys(tx).filter((model) => /lunch/i.test(model))).toEqual([]);
    });

    it('a stretch limit left on the work rule (a row an older read returned) is no limit: only the post’s counts', async () => {
      tx.teacherWorkRule.findMany.mockResolvedValue([
        rule(S, { maxConsecutiveTeachingMinutes: 120, consecutiveBreakMinutes: 90 }),
      ]);
      const answer = await service.candidates(LESSON, planner(true));
      expect(codesOf(answer, S)).toBeUndefined();
      expect(answer.candidates.map((c) => c.userId)).toContain(S);
    });

    it('the free-day wish ranks down one who teaches nothing that Wednesday, not one who teaches then', async () => {
      tx.teacherWorkRule.findMany.mockResolvedValue([rule(S, { preferredFreeDayOfWeek: 3 }), rule(P, { preferredFreeDayOfWeek: 3 })]);
      const answer = await service.candidates(LESSON, testUser());
      const reasons = (userId: string) => answer.candidates.find((c) => c.userId === userId)!.reasons;
      expect(reasons(P)).toContainEqual({ code: 'FREE_DAY_WISH', params: {}, points: -10 });
      expect(reasons(S).map((r) => r.code)).not.toContain('FREE_DAY_WISH');
      // Thursday's wish is not Wednesday's.
      tx.teacherWorkRule.findMany.mockResolvedValue([rule(P, { preferredFreeDayOfWeek: 4 })]);
      const thursday = await service.candidates(LESSON, testUser());
      expect(thursday.candidates.find((c) => c.userId === P)!.reasons.map((r) => r.code)).not.toContain('FREE_DAY_WISH');
    });

    it('the proposal leaves the limited post out without naming it, and apply refuses an item the limit now refuses', async () => {
      oneDayPost();
      tx.$queryRaw.mockResolvedValue([
        {
          absenceId: ABSENCE,
          absentTeacherId: A,
          lessonId: LESSON,
          isLive: true,
          decisionId: null,
          decision: null,
          decidedAt: null,
          removedTeachers: null,
          date: D,
          startsAt: START,
          endsAt: END,
          subjectId: 'ma',
          studentGroupId: '7a',
          roomId: null,
          lessonStatus: 'SCHEDULED',
          cancelCause: null,
          absenceStartsAt: new Date('2026-10-13T22:00:00Z'),
          absenceEndsAt: new Date('2026-10-14T22:00:00Z'),
          absenceStatus: 'ACTIVE',
          teachers: [{ teacherId: A, role: 'LEAD' }],
          extraGroupIds: [],
          coveringSubstituteIds: [],
        },
      ]);
      const proposal = await service.proposal(D, [], testUser({ channel: 'WEB' }));
      expect(proposal.items.map((item) => item.userId)).toEqual([P]);
      expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [P] }]);

      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      await expect(
        service.apply(D, { basis, items: [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }] }, testUser()),
      ).rejects.toMatchObject({ response: { code: 'COVER_PROPOSAL_STALE', params: { lessonId: LESSON } } });
      expect(cover.decideInTransaction).not.toHaveBeenCalled();
    });
  });

  describe('the basis of a proposal', () => {
    it('asks for the day’s bookings that make a person busy, a day of an external hire (Lokal) making nobody busy', async () => {
      const tx = createTxMock();

      await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');

      expect(tx.roomBooking.findMany).toHaveBeenCalledTimes(1);
      expect(tx.roomBooking.findMany.mock.calls[0]![0].where).toMatchObject({ status: { in: ['PENDING', 'APPROVED'] }, externalBookingId: null });
    });
  });

  describe('Sammanhängande undervisning in the day proposal and its apply', () => {
    const queued = () =>
      tx.$queryRaw.mockResolvedValue([
        {
          absenceId: ABSENCE,
          absentTeacherId: A,
          lessonId: LESSON,
          isLive: true,
          decisionId: null,
          decision: null,
          decidedAt: null,
          removedTeachers: null,
          date: D,
          startsAt: START,
          endsAt: END,
          subjectId: 'ma',
          studentGroupId: '7a',
          roomId: null,
          lessonStatus: 'SCHEDULED',
          cancelCause: null,
          absenceStartsAt: new Date('2026-10-13T22:00:00Z'),
          absenceEndsAt: new Date('2026-10-14T22:00:00Z'),
          absenceStatus: 'ACTIVE',
          teachers: [{ teacherId: A, role: 'LEAD' }],
          extraGroupIds: [],
          coveringSubstituteIds: [],
        },
      ]);
    // S teaches 08:00–09:00 local and the cover is 10:00–11:00: with an hour and a half
    // needed to rest, that is 180 minutes in a row on a limit of 120.
    const limit = (extra: Record<string, unknown> = {}) =>
      tx.teacherEmployment.findMany.mockResolvedValue([
        {
          userId: S,
          employmentPercent: 100,
          reductionPercent: 0,
          contractKind: 'FERIE',
          teachingTargetMinutesPerWeek: 900,
          signature: null,
          maxConsecutiveTeachingMinutes: 120,
          consecutiveBreakMinutes: 90,
          ...extra,
        },
      ]);

    it('the proposal leaves a teacher out whose stretch the cover would lengthen, and apply refuses an item it now refuses', async () => {
      queued();
      limit();
      const proposal = await service.proposal(D, [], testUser({ channel: 'WEB' }));
      expect(proposal.items.map((item) => item.userId)).toEqual([P]);

      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      await expect(
        service.apply(D, { basis, items: [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }] }, testUser()),
      ).rejects.toMatchObject({ response: { code: 'COVER_PROPOSAL_STALE', params: { lessonId: LESSON } } });
      expect(cover.decideInTransaction).not.toHaveBeenCalled();
    });

    it('the proposal, and the refusal apply gives, name neither the post nor a figure of its limit to a reader without HR-läs', async () => {
      queued();
      // 137 and 97 are in nothing else of a response: S's 180 minutes in a row are over it.
      limit({ maxConsecutiveTeachingMinutes: 137, consecutiveBreakMinutes: 97 });
      const planner = testUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false, channel: 'WEB' });

      const proposal = await service.proposal(D, [], planner);
      expect(proposal.items.map((item) => item.userId)).toEqual([P]);
      expect(JSON.stringify(proposal)).not.toMatch(/137|\b97\b|CONSECUTIVE|breakMinutes/);
      // S is left out without being named, so S's post is not read for the answer.
      expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [P] }]);

      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const refused = await service
        .apply(D, { basis, items: [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }] }, planner)
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({ response: { code: 'COVER_PROPOSAL_STALE', params: { lessonId: LESSON } } });
      expect(JSON.stringify((refused as { response: unknown }).response)).not.toMatch(/137|\b97\b|CONSECUTIVE|breakMinutes/);
    });

    it('with an hour of rest between, the same teacher is proposed and apply takes the item', async () => {
      queued();
      limit({ consecutiveBreakMinutes: 60 });
      const proposal = await service.proposal(D, [], testUser({ channel: 'WEB' }));
      expect(proposal.items.map((item) => item.userId)).toContain(S);

      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      await service.apply(D, { basis, items: [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }] }, testUser());
      expect(cover.decideInTransaction).toHaveBeenCalled();
    });
  });

  it('candidates under LAST_RESORT: the pool after every colleague, whatever the points', async () => {
    const answer = await service.candidates(LESSON, testUser());
    expect(answer.candidates.map((c) => c.kind)).toEqual(['STAFF', 'POOL']);
  });

  it('candidates 404 for a lesson the caller cannot see', async () => {
    tx.calendarLesson.findMany.mockResolvedValue([]);
    await expect(service.candidates(LESSON, testUser())).rejects.toThrow('Lesson not found.');
  });

  /*
   * A tioårig läsår (SFS 2025:729). The lesson's span is its year's — a 10A
   * is 10 — and the behörighet is stated in NIOARIG, so strongestOn is asked
   * of the span read through the year's numbering: S's "7–9" holds the
   * tioårig 10A (NIOARIG 9), not its 11 (NIOARIG 10) nor its 7 (NIOARIG 6).
   * The QUAL_ reason names the årskurs as the year numbers it. A nioårig
   * läsår ranks as it always did. Only the year row's numbering is read for
   * this; its dates stay the fixture's.
   */
  const yearNumbered = (gradeNumbering: 'NIOARIG' | 'TIOARIG' | undefined, grade: number) => {
    const row: Record<string, unknown> = {
      id: 'year',
      isActive: true,
      predecessorId: null,
      startDate: new Date('2026-08-17T00:00:00.000Z'),
      endDate: new Date('2027-06-11T00:00:00.000Z'),
      ...(gradeNumbering ? { gradeNumbering } : {}),
    };
    // Answered by its select, as the database does: a select without the numbering reads nioårig.
    tx.academicYear.findFirst.mockImplementation((query?: { select?: Record<string, boolean> }) =>
      Promise.resolve(
        query?.select
          ? Object.fromEntries(Object.keys(query.select).filter((key) => key in row).map((key) => [key, row[key]]))
          : row,
      ),
    );
    jest.mocked(attendanceSpan).mockResolvedValue({ min: grade, max: grade });
  };
  // The module mock's span, put back for the tests that rely on its 7.
  afterEach(() => jest.mocked(attendanceSpan).mockResolvedValue({ min: 7, max: 7 }));

  describe('in a tioårig läsår', () => {
    const candidateS = async () =>
      (await service.candidates(LESSON, testUser())).candidates.find((c) => c.userId === S)!;
    const qualReasons = <R extends { code: string }>(candidate: { reasons: R[] }) =>
      candidate.reasons.filter((r) => r.code.startsWith('QUAL_'));

    it('ranks a 7–9 behörighet on a tioårig 10A as LEGITIMATION, the reason naming åk 10', async () => {
      yearNumbered('TIOARIG', 10);
      const s = await candidateS();
      expect(s.qualificationKind).toBe('LEGITIMATION');
      expect(qualReasons(s)).toEqual([
        expect.objectContaining({ code: 'QUAL_LEGITIMATION', params: { subject: 'Matematik', grades: '10' } }),
      ]);
    });

    it('gives a 7–9 behörighet nothing on a tioårig 11, nor on a tioårig 7', async () => {
      for (const grade of [11, 7]) {
        yearNumbered('TIOARIG', grade);
        const s = await candidateS();
        expect(s.qualificationKind).toBeNull();
        expect(qualReasons(s)).toEqual([]);
      }
    });

    it('a nioårig läsår, the numbering stored or absent, as it always did: nothing on its 10, LEGITIMATION on its 7', async () => {
      for (const numbering of ['NIOARIG', undefined] as const) {
        yearNumbered(numbering, 10);
        expect((await candidateS()).qualificationKind).toBeNull();

        yearNumbered(numbering, 7);
        const s = await candidateS();
        expect(s.qualificationKind).toBe('LEGITIMATION');
        expect(qualReasons(s)[0]?.params).toEqual({ subject: 'Matematik', grades: '7' });
      }
    });

    it('reads the numbering with the class’s year, in the one read that gives its id and dates', async () => {
      yearNumbered('TIOARIG', 10);
      await candidateS();
      expect(tx.academicYear.findFirst).toHaveBeenCalledTimes(1);
      expect(tx.academicYear.findFirst).toHaveBeenCalledWith({
        where: { studentGroups: { some: { id: '7a' } } },
        select: { id: true, isActive: true, predecessorId: true, startDate: true, endDate: true, gradeNumbering: true },
      });
    });
  });

  describe('Fördela dagen', () => {
    const pair = {
      absenceId: ABSENCE,
      absentTeacherId: A,
      lessonId: LESSON,
      isLive: true,
      decisionId: null,
      decision: null,
      decidedAt: null,
      removedTeachers: null,
      date: D,
      startsAt: START,
      endsAt: END,
      subjectId: 'ma',
      studentGroupId: '7a',
      roomId: null,
      lessonStatus: 'SCHEDULED',
      cancelCause: null,
      absenceStartsAt: new Date('2026-10-13T22:00:00Z'),
      absenceEndsAt: new Date('2026-10-14T22:00:00Z'),
      absenceStatus: 'ACTIVE',
      teachers: [{ teacherId: A, role: 'LEAD' }],
      extraGroupIds: [],
      coveringSubstituteIds: [],
    };

    it("scores a changing post by the year's target for a reader without HR-läs, and by the week's for one with it (Roller i skolan)", async () => {
      tx.$queryRaw.mockResolvedValue([pair]);
      tx.teacherEmploymentPeriod.findMany.mockResolvedValue([
        { userId: S, validFrom: new Date('2026-10-12T00:00:00Z'), validTo: null, employmentPercent: 50, reductionPercent: 0, teachingTargetMinutesPerWeek: 30 },
      ]);
      tx.schoolBreak.findMany.mockResolvedValue([]);
      const planner = testUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false });
      const reasonsOf = async (user: ReturnType<typeof testUser>) =>
        (await service.proposal(D, [], user)).items.find((item) => item.userId === S)!.reasons;
      const shown = (await service.candidates(LESSON, planner)).candidates.find((c) => c.userId === S)!;
      // The same year's figure as the lesson's candidates, never the week's 30.
      expect((await reasonsOf(planner)).find((r) => r.code === 'UNDER_TARGET')).toEqual(
        shown.reasons.find((r) => r.code === 'UNDER_TARGET'),
      );
      expect((await reasonsOf(planner)).map((r) => r.code)).not.toContain('OVER_TARGET');
      expect((await reasonsOf({ ...planner, hrRead: true })).map((r) => r.code)).toContain('OVER_TARGET');
    });

    it('proposes the open lessons of the day with a basis, writing nothing', async () => {
      tx.$queryRaw.mockResolvedValue([pair]);
      const proposal = await service.proposal(D, [], testUser());
      expect(proposal.items.map((item) => [item.lessonId, item.absenceId, item.userId])).toEqual([[LESSON, ABSENCE, S]]);
      expect(proposal.basis).toMatch(/^[0-9a-f]{64}$/);
      expect(tx.teacherAbsenceCover.create).not.toHaveBeenCalled();
      // Leaving the best one out gives the next.
      const without = await service.proposal(D, [S], testUser());
      expect(without.items.map((item) => item.userId)).toEqual([P]);
      // Nothing open: nothing proposed, nothing more read.
      tx.$queryRaw.mockResolvedValue([{ ...pair, lessonStatus: 'CANCELLED' }]);
      expect((await service.proposal(D, [], testUser())).items).toEqual([]);
    });

    it('scores a tioårig 10A’s behörighet in NIOARIG as the candidates do, the reason naming åk 10; its 11 gets none', async () => {
      tx.$queryRaw.mockResolvedValue([pair]);
      const qualOfS = async () =>
        (await service.proposal(D, [], testUser())).items
          .find((item) => item.userId === S)!
          .reasons.filter((r) => r.code.startsWith('QUAL_'));

      yearNumbered('TIOARIG', 10);
      expect(await qualOfS()).toEqual([
        expect.objectContaining({ code: 'QUAL_LEGITIMATION', params: { subject: 'Matematik', grades: '10' } }),
      ]);
      // S is still the one proposed (the pool is LAST_RESORT), with no behörighet to show.
      yearNumbered('TIOARIG', 11);
      expect(await qualOfS()).toEqual([]);
      // The same 10 in a nioårig läsår is past the 7–9.
      yearNumbered('NIOARIG', 10);
      expect(await qualOfS()).toEqual([]);
    });

    it('records the substitutes it would book as EMPLOYMENT (each comes with their counter and load), and the absences, ids only, not at all', async () => {
      tx.$queryRaw.mockResolvedValue([pair]);
      const proposal = await service.proposal(D, [], testUser({ channel: 'WEB' }));
      expect(proposal.items.map((item) => item.userId)).toEqual([S]);
      expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [S] }]);
      // Nothing open, nobody proposed: no further row.
      tx.$queryRaw.mockResolvedValue([{ ...pair, lessonStatus: 'CANCELLED' }]);
      expect((await service.proposal(D, [], testUser())).items).toEqual([]);
      expect(recordedReads(tx)).toHaveLength(1);
    });

    it('apply locks the lessons and then the people, one statement each and in id order whatever order the items come in', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const [LOW, HIGH] = ['11111111-1111-4111-8111-111111111111', '99999999-9999-4999-8999-999999999999'];
      // The proposal's order is the reverse of the ids' (and P sorts after S).
      const items = [
        { lessonId: HIGH, absenceId: ABSENCE, userId: P },
        { lessonId: LOW, absenceId: ABSENCE, userId: S },
      ];
      tx.$executeRaw.mockClear();
      // Somebody is away: the rows' statements are sent (lockAbsent stops after the locks when there is nobody).
      tx.$executeRaw.mockResolvedValue(1);
      await expect(service.apply(D, { basis, items }, testUser())).rejects.toBeDefined();
      const locks = tx.$executeRaw.mock.calls.map(([sql]) => sql as unknown as { sql: string; values: unknown[] });
      // The per-person locks of the absent and of those the apply puts in, then the absent teachers' rows and their absences (lockAbsent, U14).
      expect(locks[1]!.sql).toContain('UNION SELECT v FROM unnest');
      expect(locks[1]!.values).toContainEqual(expect.arrayContaining([S, P]));
      expect(locks[2]!.sql).toContain('FOR KEY SHARE');
      expect(locks[3]!.sql).toContain('FOR KEY SHARE');
      expect(locks[4]!.sql).toContain('ORDER BY "id" FOR UPDATE');
      expect(locks[4]!.values).toEqual([[LOW, HIGH]]);
      expect(locks[5]!.sql).toContain('cover-teacher');
      expect(locks[5]!.values).toEqual([[S, P]]);
    });

    it('apply refuses an item whose shared teacher is at another school then: the other school is asked again under the lock', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const items = [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }];
      const usual = tx.$queryRaw.getMockImplementation();
      tx.$queryRaw.mockImplementation(async (statement: unknown) =>
        ((statement as { strings?: string[] }).strings ?? []).join('?').includes('app.shared_teacher_day(')
          ? [{ date: D, teacher_id: S, school: 'Norraskolan', start_time: new Date('1970-01-01T00:00:00Z'), end_time: new Date('1970-01-01T23:00:00Z'), travel_minutes: null }]
          : usual?.(statement),
      );
      await expect(service.apply(D, { basis, items }, testUser())).rejects.toMatchObject({ response: { code: 'COVER_PROPOSAL_STALE' } });
      expect(cover.decideInTransaction).not.toHaveBeenCalled();
    });

    it('apply writes what the day decided before it writes the notices, and gives the store the day’s läsår', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const items = [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }];
      let readsBefore = -1;
      let readsAfter = -1;
      cover.decideInTransaction.mockImplementationOnce(async (_tx: unknown, _args: unknown, _user: unknown, store: any) => {
        const lesson = await store.lesson(LESSON);
        await store.removeTeachers(lesson, null);
        await store.addSubstitute(lesson, S);
        readsBefore = tx.calendarLessonTeacher.findMany.mock.calls.length;
        // The läsår the apply read the day for: the store has that day already and reads no other.
        await store.personDay({ date: D, timezone: 'Europe/Stockholm', academicYearId: 'year', substitute: { id: S, role: 'TEACHER', isActive: true } });
        readsAfter = tx.calendarLessonTeacher.findMany.mock.calls.length;
        return { lessonIds: [LESSON], dates: [D], notices: [], classNotices: [], warnings: [] };
      });
      await expect(service.apply(D, { basis, items }, testUser())).resolves.toEqual({ applied: 1 });
      expect(readsAfter).toBe(readsBefore);
      expect(tx.calendarLessonTeacher.createMany).toHaveBeenCalledTimes(1);
      expect(tx.calendarLessonTeacher.createMany.mock.invocationCallOrder[0]!).toBeLessThan(cover.tellWithin.mock.invocationCallOrder[0]!);
    });

    it('apply: a basis that moved is a 409 writing nothing; the same basis writes every item as a decision, in one transaction', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const items = [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }];
      await expect(service.apply(D, { basis: '0'.repeat(64), items }, testUser())).rejects.toMatchObject({
        response: { code: 'COVER_PROPOSAL_STALE' },
      });
      expect(cover.decideInTransaction).not.toHaveBeenCalled();

      tx.$executeRaw.mockClear();
      tx.$executeRaw.mockResolvedValue(1);
      await expect(service.apply(D, { basis, items }, testUser())).resolves.toEqual({ applied: 1 });
      // Each decision reads and writes through the day's store, never the transaction one lesson at a time.
      expect(cover.decideInTransaction).toHaveBeenCalledWith(
        tx,
        { lessonId: LESSON, absenceId: ABSENCE, kind: 'SUBSTITUTE', substituteId: S, expected: 'OPEN' },
        expect.anything(),
        expect.objectContaining({ lesson: expect.any(Function), writeDecision: expect.any(Function), openQuestions: expect.any(Function) }),
      );
      expect(cover.afterCommit).toHaveBeenCalledTimes(1);
      // The day's lock, then the people's locks and the absent teachers' rows, then the lessons', then the people's locks again (already held).
      const locks = tx.$executeRaw.mock.calls.map(([sql]) => (sql as { sql: string }).sql);
      expect(locks[0]).toContain("'cover:'");
      expect(locks[1]).toContain('UNION SELECT v FROM unnest');
      expect(locks[2]).toContain('FOR KEY SHARE');
      expect(locks[3]).toContain('FOR KEY SHARE');
      expect(locks[4]).toContain('FOR UPDATE');
      expect(locks[5]).toContain('cover-teacher');
    });

    it('apply, pressed again after a lost answer: done only when every item is already this administrator’s decision, behind the write’s own locks', async () => {
      const items = [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }];
      const decided = { absenceId: ABSENCE, calendarLessonId: LESSON, substituteId: S };
      tx.teacherAbsenceCover.findMany.mockImplementation(async (query: { where?: { decidedByUserId?: unknown } }) =>
        query.where && 'decidedByUserId' in query.where ? [decided] : [],
      );
      tx.$executeRaw.mockClear();
      tx.$executeRaw.mockResolvedValue(1);
      await expect(service.apply(D, { basis: '0'.repeat(64), items }, testUser())).resolves.toEqual({ applied: 0, alreadyApplied: 1 });
      expect(cover.decideInTransaction).not.toHaveBeenCalled();
      expect(cover.afterCommit).not.toHaveBeenCalled();
      const asked = tx.teacherAbsenceCover.findMany.mock.calls.find(([query]) => query.where?.decidedByUserId !== undefined)!;
      expect(asked[0].where).toEqual({
        decision: 'SUBSTITUTE',
        decidedByUserId: testUser().userId,
        OR: [{ absenceId: ABSENCE, calendarLessonId: LESSON, substituteId: S }],
      });
      const locks = tx.$executeRaw.mock.calls.map(([sql]) => (sql as { sql: string }).sql);
      expect(locks.slice(0, 6)).toEqual([
        expect.stringContaining("'cover:'"),
        expect.stringContaining('UNION SELECT v FROM unnest'),
        expect.stringContaining('FOR KEY SHARE'),
        expect.stringContaining('FOR KEY SHARE'),
        expect.stringContaining('FOR UPDATE'),
        expect.stringContaining('cover-teacher'),
      ]);
      const askedAt = tx.teacherAbsenceCover.findMany.mock.invocationCallOrder[tx.teacherAbsenceCover.findMany.mock.calls.indexOf(asked)]!;
      expect(tx.$executeRaw.mock.invocationCallOrder[5]!).toBeLessThan(askedAt);

      // One item missing among them: stale, as before.
      const two = [...items, { lessonId: '66666666-6666-4666-8666-666666666666', absenceId: ABSENCE, userId: P }];
      await expect(service.apply(D, { basis: '0'.repeat(64), items: two }, testUser())).rejects.toMatchObject({ response: { code: 'COVER_PROPOSAL_STALE' } });

      // Another person on a pair that is decided is not "done": nobody put that person in (the pair is found by its vikarie too).
      const twice = [...items, { lessonId: LESSON, absenceId: ABSENCE, userId: P }];
      await expect(service.apply(D, { basis: '0'.repeat(64), items: twice }, testUser())).rejects.toMatchObject({ response: { code: 'COVER_PROPOSAL_STALE' } });
    });

    it('apply refuses, naming the lesson, an absence withdrawn while the day was decided', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const items = [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }];
      const before = tx.teacherAbsence.findMany.getMockImplementation() ?? (async () => []);
      // The re-read after the writes finds the item's absence no longer ACTIVE; every other read is as before.
      let reread: unknown;
      tx.teacherAbsence.findMany.mockImplementation(async (query: { where?: { id?: unknown; status?: unknown }; select?: unknown }) => {
        if (query.where?.id && query.where.status === 'ACTIVE') {
          reread = query;
          return [];
        }
        return (before as (q: unknown) => Promise<unknown>)(query);
      });
      await expect(service.apply(D, { basis, items }, testUser())).rejects.toMatchObject({
        response: { code: 'COVER_NOT_AFFECTED', params: { lessonId: LESSON } },
      });
      expect(reread).toEqual({ where: { id: { in: [ABSENCE] }, status: 'ACTIVE' }, select: { id: true, startsAt: true, endsAt: true } });
      // Asked last, after the decisions' notices: the whole transaction is refused with them.
      expect(cover.decideInTransaction).toHaveBeenCalled();
      expect(cover.tellWithin).toHaveBeenCalled();
      expect(cover.afterCommit).not.toHaveBeenCalled();
    });

    // The spies on the day's store are taken off again after each test: later tests use the real flush.
    afterEach(() => jest.restoreAllMocks());

    it('apply names the lesson of an absence that was removed while the day was decided, when the writes are refused by the key (g614 L-1)', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const items = [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }];
      // The day's writes are refused by the key to the absence: the transaction is aborted, so the lesson is named after it, from a read of its own.
      const real = dayStore.loadDayStore;
      jest.spyOn(dayStore, 'loadDayStore').mockImplementation(async (...args) => ({
        ...(await real(...args)),
        flush: async () => {
          throw new Prisma.PrismaClientKnownRequestError('Foreign key constraint violated', { code: 'P2003', clientVersion: 'test' });
        },
      }));
      const before = tx.teacherAbsence.findMany.getMockImplementation() ?? (async () => []);
      let named: unknown;
      tx.teacherAbsence.findMany.mockImplementation(async (query: { where?: { id?: unknown; status?: unknown }; select?: unknown }) => {
        if (query.where?.id && query.where.status === undefined) {
          named = query;
          return [];
        }
        return (before as (q: unknown) => Promise<unknown>)(query);
      });
      await expect(service.apply(D, { basis, items }, testUser())).rejects.toMatchObject({
        response: { code: 'COVER_NOT_AFFECTED', params: { lessonId: LESSON } },
      });
      expect(named).toEqual({ where: { id: { in: [ABSENCE] } }, select: { id: true } });
      expect(cover.tellWithin).not.toHaveBeenCalled();
      expect(cover.afterCommit).not.toHaveBeenCalled();
    });

    it('apply names the lesson also when the key refusal comes from a raw statement (P2010 with 23503 under it), as the day\'s UPDATEs of its own decisions give it (g614 L-1)', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const items = [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }];
      const real = dayStore.loadDayStore;
      jest.spyOn(dayStore, 'loadDayStore').mockImplementation(async (...args) => ({
        ...(await real(...args)),
        flush: async () => {
          throw new Prisma.PrismaClientKnownRequestError('Raw query failed', { code: 'P2010', clientVersion: 'test', meta: { driverAdapterError: { cause: { originalCode: '23503' } } } });
        },
      }));
      const before = tx.teacherAbsence.findMany.getMockImplementation() ?? (async () => []);
      tx.teacherAbsence.findMany.mockImplementation(async (query: { where?: { id?: unknown; status?: unknown } }) =>
        query.where?.id && query.where.status === undefined ? [] : (before as (q: unknown) => Promise<unknown>)(query),
      );
      await expect(service.apply(D, { basis, items }, testUser())).rejects.toMatchObject({ response: { code: 'COVER_NOT_AFFECTED', params: { lessonId: LESSON } } });
    });

    it('apply answers a key refusal that is not a missing absence as the write would: COVER_INVALID, not a lesson that is not affected (g614 L-1)', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const items = [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }];
      const real = dayStore.loadDayStore;
      jest.spyOn(dayStore, 'loadDayStore').mockImplementation(async (...args) => ({
        ...(await real(...args)),
        flush: async () => {
          throw new Prisma.PrismaClientKnownRequestError('Foreign key constraint violated', { code: 'P2003', clientVersion: 'test' });
        },
      }));
      // The absence is still there (it is the substitute that is gone, say): nothing to name.
      const before = tx.teacherAbsence.findMany.getMockImplementation() ?? (async () => []);
      tx.teacherAbsence.findMany.mockImplementation(async (query: { where?: { id?: unknown; status?: unknown } }) =>
        query.where?.id && query.where.status === undefined ? [{ id: ABSENCE }] : (before as (q: unknown) => Promise<unknown>)(query),
      );
      await expect(service.apply(D, { basis, items }, testUser())).rejects.toMatchObject({ response: { code: 'COVER_INVALID' } });
    });

    it('apply lets another failure of the writes through as it was', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const real = dayStore.loadDayStore;
      jest.spyOn(dayStore, 'loadDayStore').mockImplementation(async (...args) => ({ ...(await real(...args)), flush: async () => Promise.reject(new Error('connection lost')) }));
      await expect(service.apply(D, { basis, items: [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }] }, testUser())).rejects.toThrow('connection lost');
      // It asks nothing of the absences afterwards: that read is for a refusal by a key.
      expect(tx.teacherAbsence.findMany).not.toHaveBeenCalledWith({ where: { id: { in: [ABSENCE] } }, select: { id: true } });
    });

    it('apply refuses, naming the lesson, an absence whose time was moved off the lesson while the day was decided (and lets a pair that had a decision be)', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const items = [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }];
      const before = tx.teacherAbsence.findMany.getMockImplementation() ?? (async () => []);
      // The re-read after the writes finds the absence ACTIVE but over another day: every other read is as before.
      const moved = { id: ABSENCE, startsAt: new Date('2000-01-01T00:00:00Z'), endsAt: new Date('2000-01-02T00:00:00Z') };
      tx.teacherAbsence.findMany.mockImplementation(async (query: { where?: { id?: unknown; status?: unknown } }) =>
        query.where?.id && query.where.status === 'ACTIVE' ? [moved] : (before as (q: unknown) => Promise<unknown>)(query),
      );
      await expect(service.apply(D, { basis, items }, testUser())).rejects.toMatchObject({
        response: { code: 'COVER_NOT_AFFECTED', params: { lessonId: LESSON } },
      });
      expect(cover.afterCommit).not.toHaveBeenCalled();

      // A pair that had a decision when the day was read is let through, as the board lets it be decided again outside its absence.
      const decision = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', absenceId: ABSENCE, calendarLessonId: LESSON, absentTeacherId: A, removedTeachers: [], decision: 'SUBSTITUTE', substituteId: P, previousNote: null, decidedAt: new Date('2026-10-13T10:00:00Z') };
      const decisions = tx.teacherAbsenceCover.findMany.getMockImplementation() ?? (async () => []);
      tx.teacherAbsenceCover.findMany.mockImplementation(async (query: { where?: { calendarLessonId?: unknown } }) =>
        query.where?.calendarLessonId ? [decision] : (decisions as (q: unknown) => Promise<unknown>)(query),
      );
      // (the decision is part of what the day's basis is made of)
      await expect(service.apply(D, { basis: await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm'), items }, testUser())).resolves.toEqual({ applied: 1 });
    });

    it('apply tells the notices in the decision\'s own transaction when they fit, and says in its answer which lessons it could not tell (g1 of the time-limit review)', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      const items = [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }];
      await service.apply(D, { basis, items }, testUser());
      // Inside the write, after the decisions, and before the commit.
      expect(cover.tellWithin).toHaveBeenCalledWith(tx, expect.anything(), expect.objectContaining({ lessonIds: [LESSON], byWeek: true }));
      expect(cover.tellWithin.mock.invocationCallOrder[0]!).toBeLessThan(cover.afterCommit.mock.invocationCallOrder[0]!);
      cover.afterCommit.mockResolvedValueOnce({ unnotified: [LESSON] });
      await expect(service.apply(D, { basis, items }, testUser())).resolves.toEqual({ applied: 1, unnotified: [LESSON] });
    });

    it('apply re-checks every item against the rules with the earlier ones applied', async () => {
      const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
      // S twice at one hour: the second breaks BUSY_LESSON against the first.
      tx.calendarLesson.findMany.mockImplementation((query: { where: { id?: { in: string[] }; date?: unknown } }) =>
        Promise.resolve(
          query.where.id
            ? query.where.id.in.map((id) => ({
                id,
                schoolId: 'school',
                date: new Date(`${D}T00:00:00.000Z`),
                startsAt: START,
                endsAt: END,
                subjectId: 'ma',
                studentGroupId: '7a',
                teachers: [{ teacherId: A }],
                extraGroups: [],
                participants: [],
              }))
            : [{ id: LESSON, startsAt: START, endsAt: END, status: 'SCHEDULED', teachers: [{ teacherId: A, role: 'LEAD' }] }],
        ),
      );
      const second = '46464646-4646-4646-8646-464646464646';
      await expect(
        service.apply(
          D,
          { basis, items: [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }, { lessonId: second, absenceId: ABSENCE, userId: S }] },
          testUser(),
        ),
      ).rejects.toMatchObject({ response: { code: 'COVER_PROPOSAL_STALE', params: { lessonId: second } } });
      expect(cover.decideInTransaction).not.toHaveBeenCalled();
    });

    describe('two pairs of one lesson', () => {
      const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const ABSENCE_B = '56565656-5656-4565-8565-565656565656';
      const ABSENCE_S = '57575757-5757-4575-8575-575757575757';
      const lessonWith = (teacherIds: string[], roles: string[]) =>
        tx.calendarLesson.findMany.mockImplementation((query: { where: { id?: unknown } }) =>
          Promise.resolve(
            query.where.id
              ? [
                  {
                    id: LESSON,
                    schoolId: 'school',
                    date: new Date(`${D}T00:00:00.000Z`),
                    startsAt: START,
                    endsAt: END,
                    subjectId: 'ma',
                    studentGroupId: '7a',
                    teachers: teacherIds.map((teacherId) => ({ teacherId })),
                    extraGroups: [],
                    participants: [],
                  },
                ]
              : [
                  {
                    id: LESSON,
                    startsAt: START,
                    endsAt: END,
                    status: 'SCHEDULED',
                    teachers: teacherIds.map((teacherId, i) => ({ teacherId, role: roles[i] })),
                  },
                ],
          ),
        );

      it('both co-teachers away: two different people, and the apply takes the proposal as it is', async () => {
        lessonWith([A, B], ['LEAD', 'ASSISTANT']);
        tx.user.findMany.mockResolvedValue([
          { id: A, role: 'TEACHER', isActive: true },
          { id: B, role: 'TEACHER', isActive: true },
          { id: BUSY, role: 'TEACHER', isActive: true },
          { id: P, role: 'TEACHER', isActive: true },
          { id: S, role: 'TEACHER', isActive: true },
        ]);
        tx.teacherAbsence.findMany.mockResolvedValue([
          { id: ABSENCE, userId: A, startsAt: new Date('2026-10-13T22:00:00Z'), endsAt: new Date('2026-10-14T22:00:00Z') },
          { id: ABSENCE_B, userId: B, startsAt: new Date('2026-10-13T22:00:00Z'), endsAt: new Date('2026-10-14T22:00:00Z') },
        ]);
        const teachers = [{ teacherId: A, role: 'LEAD' }, { teacherId: B, role: 'ASSISTANT' }];
        tx.$queryRaw.mockResolvedValue([
          { ...pair, teachers },
          { ...pair, absenceId: ABSENCE_B, absentTeacherId: B, teachers },
        ]);
        const proposal = await service.proposal(D, [], testUser());
        expect(proposal.items.map((item) => [item.absenceId, item.userId]).sort()).toEqual(
          [
            [ABSENCE, S],
            [ABSENCE_B, P],
          ].sort(),
        );
        const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
        await expect(
          service.apply(D, { basis, items: proposal.items.map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId })) }, testUser()),
        ).resolves.toEqual({ applied: 2 });
      });

      it('apply refuses one person on two pairs of one lesson, naming the lesson, before anything is written', async () => {
        lessonWith([A, B], ['LEAD', 'ASSISTANT']);
        const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
        await expect(
          service.apply(
            D,
            {
              basis,
              items: [
                { lessonId: LESSON, absenceId: ABSENCE, userId: S },
                { lessonId: LESSON, absenceId: ABSENCE_B, userId: S },
              ],
            },
            testUser(),
          ),
        ).rejects.toMatchObject({ response: { code: 'COVER_PROPOSAL_STALE', params: { lessonId: LESSON } } });
        expect(cover.decideInTransaction).not.toHaveBeenCalled();
      });

      it('a substitute who is away beside the stale decision they held: only their pair is proposed, which covers both', async () => {
        lessonWith([S], ['SUBSTITUTE']);
        tx.teacherAbsence.findMany.mockResolvedValue([
          { id: ABSENCE, userId: A, startsAt: new Date('2026-10-13T22:00:00Z'), endsAt: new Date('2026-10-14T22:00:00Z') },
          { id: ABSENCE_S, userId: S, startsAt: new Date('2026-10-13T22:00:00Z'), endsAt: new Date('2026-10-14T22:00:00Z') },
        ]);
        const teachers = [{ teacherId: S, role: 'SUBSTITUTE' }];
        tx.$queryRaw.mockResolvedValue([
          {
            ...pair,
            isLive: false,
            decisionId: 'd-a',
            decision: 'SUBSTITUTE',
            decidedAt: new Date('2026-10-13T12:00:00Z'),
            removedTeachers: [{ teacherId: A, role: 'LEAD' }],
            teachers,
          },
          { ...pair, absenceId: ABSENCE_S, absentTeacherId: S, teachers },
        ]);
        const proposal = await service.proposal(D, [], testUser());
        expect(proposal.items.map((item) => [item.absenceId, item.userId])).toEqual([[ABSENCE_S, P]]);
        expect(proposal.unassigned).toEqual([]);
      });

      it('an item the board refuses during the apply names its lesson, as a bulk does', async () => {
        const basis = await basisOf(tx as never, testUser().schoolId as string, D, 'Europe/Stockholm');
        const { ConflictException } = await import('@nestjs/common');
        cover.decideInTransaction.mockRejectedValueOnce(new ConflictException({ message: 'x', code: 'COVER_STALE', params: { current: 'COVERED' } }));
        await expect(
          service.apply(D, { basis, items: [{ lessonId: LESSON, absenceId: ABSENCE, userId: S }] }, testUser()),
        ).rejects.toMatchObject({ response: { code: 'COVER_STALE', params: { current: 'COVERED', lessonId: LESSON } } });
      });
    });
  });

  describe('Fördela veckan', () => {
    const [MON, WED, THU] = ['2026-10-12', D, '2026-10-15'];
    const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const T = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const [LW, LT] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    const ABS_A = ABSENCE;
    const ABS_B = '66666666-6666-4666-8666-666666666666';
    const at = (date: string, hour: number) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00.000Z`);
    const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

    interface Row {
      id: string;
      date: string;
      teachers: string[];
      start?: number;
      /** 7a unless said. */
      group?: string;
    }
    let lessons: Row[];
    let absences: { id: string; userId: string; date: string }[];
    /** Who has one teaching day a week: the limit of their post. */
    let oneDay: string[];
    /** Lessons somebody has been given already, by lesson id. */
    let coveredBy: Record<string, string>;

    const startsAt = (row: Row) => at(row.date, row.start ?? 8);
    const endsAt = (row: Row) => at(row.date, (row.start ?? 8) + 1);
    const asked = (query: { where?: { date?: Date | { gte: Date; lte: Date } } }, date: string): boolean => {
      const wanted = query.where?.date;
      if (!wanted) return true;
      if (wanted instanceof Date) return wanted.getTime() === day(date).getTime();
      return day(date) >= wanted.gte && day(date) <= wanted.lte;
    };
    const within = (filter: string | { in: string[] } | undefined, value: string) =>
      filter === undefined || (typeof filter === 'string' ? filter === value : filter.in.includes(value));

    /** The board's rows of the open pairs on the dates the statement asks between. */
    const boardRows = (from: string, to: string) =>
      absences.flatMap((absence) =>
        lessons
          .filter((row) => row.date === absence.date && row.date >= from && row.date <= to && row.teachers.includes(absence.userId))
          .map((row) => ({
            absenceId: absence.id,
            absentTeacherId: absence.userId,
            lessonId: row.id,
            isLive: true,
            decisionId: null,
            decision: coveredBy[row.id] ? 'SUBSTITUTE' : null,
            decidedAt: null,
            removedTeachers: null,
            date: row.date,
            startsAt: startsAt(row),
            endsAt: endsAt(row),
            subjectId: 'ma',
            studentGroupId: row.group ?? '7a',
            roomId: null,
            lessonStatus: 'SCHEDULED',
            cancelCause: null,
            absenceStartsAt: at(row.date, 0),
            absenceEndsAt: at(row.date, 23),
            absenceStatus: 'ACTIVE',
            teachers: [
              ...row.teachers.map((teacherId) => ({ teacherId, role: 'LEAD' })),
              ...(coveredBy[row.id] ? [{ teacherId: coveredBy[row.id]!, role: 'SUBSTITUTE' }] : []),
            ],
            extraGroupIds: [],
            coveringSubstituteIds: coveredBy[row.id] ? [coveredBy[row.id]!] : [],
          })),
      );

    const week = (excluded: string[] = [], date = WED) => service.weekProposal(date, excluded, testUser({ channel: 'WEB' }));
    const picked = (answer: Awaited<ReturnType<typeof week>>) => answer.items.map((item) => [item.date, item.lessonId, item.userId]);

    beforeEach(() => {
      lessons = [
        { id: LW, date: WED, teachers: [A] },
        { id: LT, date: THU, teachers: [B], group: '8a' },
      ];
      absences = [
        { id: ABS_A, userId: A, date: WED },
        { id: ABS_B, userId: B, date: THU },
      ];
      oneDay = [];
      coveredBy = {};
      tx.user.findMany.mockResolvedValue([A, B, S, T].map((id) => ({ id, role: 'TEACHER', isActive: true })));
      tx.substitutePoolMember.findMany.mockResolvedValue([]);
      tx.substituteAvailability.findMany.mockResolvedValue([]);
      tx.teacherSubjectQualification.findMany.mockResolvedValue([]);
      tx.teachingRequirement.findMany.mockResolvedValue([]);
      tx.teacherEmployment.findMany.mockImplementation(async () =>
        oneDay.map((userId) => ({
          userId,
          employmentPercent: 20,
          reductionPercent: 0,
          contractKind: 'FERIE',
          teachingTargetMinutesPerWeek: 900,
          signature: null,
          maxTeachingDaysPerWeek: 1,
        })),
      );
      tx.calendarLesson.findMany.mockImplementation(async (query: { where: { id?: { in?: string[] }; date?: Date; teachers?: unknown } }) =>
        lessons
          // The day store also asks for the substitutes' other lessons by time: there are none in this week.
          .filter((row) => !query.where.teachers && (query.where.id?.in ? query.where.id.in.includes(row.id) : asked(query, row.date)))
          .map((row) => ({
            id: row.id,
            schoolId: 'school',
            date: day(row.date),
            startsAt: startsAt(row),
            endsAt: endsAt(row),
            status: 'SCHEDULED',
            subjectId: 'ma',
            studentGroupId: row.group ?? '7a',
            teachers: row.teachers.map((teacherId) => ({ teacherId, role: 'LEAD' })),
            extraGroups: [],
            participants: [],
          })),
      );
      tx.calendarLessonTeacher.findMany.mockImplementation(
        async (query: { where: { teacherId?: string | { in: string[] }; role?: string; calendarLesson?: { date?: { gte: Date; lte: Date } } } }) => {
          if (query.where.role === 'SUBSTITUTE') {
            return lessons
              .filter((row) => coveredBy[row.id] && asked({ where: { date: query.where.calendarLesson?.date } }, row.date))
              .map((row) => ({ teacherId: coveredBy[row.id]!, calendarLesson: { id: row.id, date: day(row.date), startsAt: startsAt(row), endsAt: endsAt(row), status: 'SCHEDULED', studentGroupId: row.group ?? '7a' } }));
          }
          return lessons
            .filter((row) => asked({ where: { date: query.where.calendarLesson?.date } }, row.date))
            .flatMap((row) =>
              row.teachers
                .filter((teacherId) => within(query.where.teacherId, teacherId))
                .map((teacherId) => ({
                  teacherId,
                  calendarLesson: { id: row.id, date: day(row.date), startsAt: startsAt(row), endsAt: endsAt(row), status: 'SCHEDULED', studentGroupId: row.group ?? '7a', subjectId: 'ma' },
                })),
            );
        },
      );
      tx.teacherAbsence.findMany.mockImplementation(
        async (query: { where?: { id?: { in: string[] }; userId?: { in: string[] }; startsAt?: { lt: Date }; endsAt?: { gt: Date } } }) =>
          absences
            .map((row) => ({ id: row.id, userId: row.userId, startsAt: at(row.date, 0), endsAt: at(row.date, 23), status: 'ACTIVE' }))
            .filter(
              (row) =>
                within(query.where?.id, row.id) &&
                within(query.where?.userId, row.userId) &&
                (!query.where?.startsAt || row.startsAt < query.where.startsAt.lt) &&
                (!query.where?.endsAt || row.endsAt > query.where.endsAt.gt),
            ),
      );
      tx.$queryRaw.mockImplementation(async (statement: unknown) => {
        const { strings = [], values = [] } = statement as { strings?: string[]; values?: unknown[] };
        if (!strings.join('?').includes('FROM "TeacherAbsences"')) return [];
        const dates = values.filter((value): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value));
        return boardRows(dates[0]!, dates[1]!);
      });
      tx.coverRequestLesson.findMany.mockResolvedValue([]);
      tx.$executeRaw.mockResolvedValue(1);
      cover.decideInTransaction.mockResolvedValue({ lessonIds: [], dates: [], notices: [], classNotices: [], warnings: [] });
    });

    it('proposes the days from today to Sunday in date order, each counting what the days before gave, with a basis per day', async () => {
      // S and T are equals: S by id on Wednesday, and on Thursday T, since S has one cover this week by then.
      const answer = await week([A, B]);
      expect(picked(answer)).toEqual([
        [WED, LW, S],
        [THU, LT, T],
      ]);
      expect(answer).toMatchObject({ from: MON, to: '2026-10-18', rows: 2, cap: 100, asked: [], unassigned: [] });
      expect(answer.basis.map((entry) => entry.date)).toEqual([WED, THU, '2026-10-16', '2026-10-17', '2026-10-18']);
      // Each is what the day proposal's own basis for that date is.
      for (const entry of answer.basis) {
        expect(entry.basis).toBe(await basisOf(tx as never, testUser().schoolId as string, entry.date, 'Europe/Stockholm'));
      }
      expect((await service.proposal(THU, [A, B], testUser())).items.map((item) => item.userId)).toEqual([S]);
    });

    const LM = '33333333-3333-4333-8333-333333333333';
    const LF = '99999999-9999-4999-8999-999999999999';
    const FRI = '2026-10-16';
    const ABS_C = '88888888-8888-4888-8888-888888888888';
    const counted = (count: number) => ({ code: 'HAS_GROUP_LESSONS', params: { count }, points: 0 });
    const counts = (answer: Awaited<ReturnType<typeof week>>) =>
      answer.items.map((item) => item.reasons.find((reason) => reason.code === 'HAS_GROUP_LESSONS')?.params['count'] ?? 0);
    const ofDay = async (date: string, excluded: string[] = [A, B]) =>
      (await service.proposal(date, excluded, testUser())).items.map((item) => [item.lessonId, item.userId]);
    /** A was away on Monday too, and `vikarie` had that lesson. */
    const onMonday = (vikarie: string) => {
      lessons = [{ id: LM, date: MON, teachers: [A] }, { id: LW, date: WED, teachers: [A] }];
      absences = [{ id: ABS_B, userId: A, date: MON }, { id: ABS_A, userId: A, date: WED }];
      coveredBy = { [LM]: vikarie };
    };

    it('goes on with who has the group’s lessons that week, a written one included: in the week and in the day', async () => {
      // S is ahead of T by id alone.
      onMonday(T);
      const answer = await week([A, B]);
      expect(picked(answer)).toEqual([[WED, LW, T]]);
      expect(answer.items[0]!.reasons[0]).toEqual(counted(1));
      expect(await ofDay(WED)).toEqual([[LW, T]]);
    });

    it('is the group’s, whoever is away, and no other group’s', async () => {
      // T had 7a on Monday, for A. Wednesday's lesson is A's too, with another group: by id. Thursday's is B's, with 7a: T's.
      lessons = [{ id: LM, date: MON, teachers: [A] }, { id: LW, date: WED, teachers: [A], group: '8a' }, { id: LT, date: THU, teachers: [B] }];
      absences = [{ id: ABS_C, userId: A, date: MON }, { id: ABS_A, userId: A, date: WED }, { id: ABS_B, userId: B, date: THU }];
      coveredBy = { [LM]: T };
      const answer = await week([A, B]);
      expect(picked(answer)).toEqual([
        [WED, LW, S],
        [THU, LT, T],
      ]);
      expect(counts(answer)).toEqual([0, 1]);
    });

    it('counts a vikarie on a lesson the board has no row for: put on it from the calendar, with nobody away', async () => {
      alsoStanding(T, LM, MON);
      expect(await ofDay(WED)).toEqual([[LW, T]]);
      expect(picked(await week([A, B]))[0]).toEqual([WED, LW, T]);
      // The week's rows, Monday to Sunday, and no cancelled lesson among them.
      expect(tx.calendarLessonTeacher.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { role: 'SUBSTITUTE', calendarLesson: { schoolId: testUser().schoolId, status: { in: ['SCHEDULED', 'COMPLETED'] }, date: { gte: day(MON), lte: day('2026-10-18') } } },
        }),
      );
    });

    it('counts a vikarie written on a later day of the week on an earlier one', async () => {
      lessons = [{ id: LW, date: WED, teachers: [A] }, { id: LF, date: FRI, teachers: [A] }];
      absences = [{ id: ABS_A, userId: A, date: WED }, { id: ABS_B, userId: A, date: FRI }];
      coveredBy = { [LF]: T };
      expect(await ofDay(WED)).toEqual([[LW, T]]);
      expect(picked(await week([A, B]))).toEqual([[WED, LW, T]]);
    });

    it('says on a row of the week how many the person has when every row is applied, later days included', async () => {
      const dates = [WED, THU, FRI];
      lessons = [LW, LT, LF].map((id, i) => ({ id, date: dates[i]!, teachers: [A] }));
      absences = [ABS_A, ABS_B, ABS_C].map((id, i) => ({ id, userId: A, date: dates[i]! }));
      const answer = await week([A, B]);
      expect(picked(answer).map(([, , userId]) => userId)).toEqual([S, S, S]);
      expect(counts(answer)).toEqual([2, 2, 2]);
    });

    /** A away: 7a and 8a on Wednesday, and 7a again on Thursday and on Friday, `fridays` times. */
    const sevenAOnward = (fridays: number) => {
      const L8 = LT;
      const rows: Row[] = [
        { id: LW, date: WED, teachers: [A] },
        { id: L8, date: WED, teachers: [A], start: 9, group: '8a' },
        { id: LM, date: THU, teachers: [A] },
        ...[8, 10].slice(0, fridays).map((start) => ({ id: start === 8 ? LF : '77777777-7777-4777-8777-777777777777', date: FRI, teachers: [A], start })),
      ];
      lessons = rows;
      absences = [ABS_A, ABS_B, ABS_C].map((id, i) => ({ id, userId: A, date: [WED, THU, FRI][i]! }));
      return L8;
    };
    const who = (answer: Awaited<ReturnType<typeof week>>, lessonId: string) => answer.items.find((item) => item.lessonId === lessonId)!.userId;

    it('counts ahead the lessons still to come of a group somebody has, when the next group is given out', async () => {
      const L8 = sevenAOnward(2);
      const answer = await week([A, B]);
      // S has 7a from its first lesson, with three to come: 8a goes to T, though S is in the building then.
      expect([who(answer, LW), who(answer, L8), who(answer, LM), who(answer, LF)]).toEqual([S, T, S, S]);
      // The row says the vikariepass that there are, none counted ahead.
      const thursday = answer.items.find((item) => item.lessonId === LM)!;
      expect(thursday.reasons.find((reason) => reason.code === 'COUNTER_WEEK')?.params).toEqual({ count: 1 });
      // A day alone reads no later day: S takes both.
      expect(await ofDay(WED)).toEqual([[LW, S], [L8, S]]);
    });

    it('counts ahead in the week’s counter alone, not in the term’s', async () => {
      const ranked = jest.spyOn(coverRank, 'rankCandidate');
      sevenAOnward(2);
      await week([A, B]);
      const counters = ranked.mock.calls.filter(([input]) => input.userId === S).map(([input]) => `${input.counter.week}/${input.counter.term}`);
      // For 8a S has one pick, and the three 7a lessons to come are in the week’s figure only.
      expect(counters).toContain('4/1');
      ranked.mockRestore();
    });

    it('asks only after the active absences of who stands as vikarie', async () => {
      onMonday(T);
      await ofDay(WED);
      expect(tx.teacherAbsence.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ status: 'ACTIVE', userId: { in: [T] } }), select: { userId: true, startsAt: true, endsAt: true } }),
      );
    });

    it('counts each row to come once: with two of them S is still ahead for the next group', async () => {
      const L8 = sevenAOnward(1);
      expect(who(await week([A, B]), L8)).toBe(S);
    });

    /** `userId` stands on a lesson as a vikarie, over and above what `coveredBy` says. */
    const alsoStanding = (userId: string, lessonId: string, on: string) => {
      const teacherRows = tx.calendarLessonTeacher.findMany.getMockImplementation()!;
      tx.calendarLessonTeacher.findMany.mockImplementation(async (query: { where: { role?: string } }) => [
        ...((await teacherRows(query)) as unknown[]),
        ...(query.where.role === 'SUBSTITUTE' ? [{ teacherId: userId, calendarLesson: { id: lessonId, date: day(on), startsAt: at(on, 8), endsAt: at(on, 9), status: 'SCHEDULED', studentGroupId: '7a' } }] : []),
      ]);
    };

    it('is had by both of two vikaries on one lesson', async () => {
      onMonday(S);
      alsoStanding(T, LM, MON);
      for (const [excluded, who] of [[[A, B], S], [[A, B, S], T]] as const) {
        const [item] = (await service.proposal(WED, [...excluded], testUser())).items;
        expect([item!.userId, item!.reasons[0]]).toEqual([who, counted(1)]);
      }
    });

    it('does not go before a better behörighet for the lesson', async () => {
      onMonday(T);
      expect(await ofDay(WED)).toEqual([[LW, T]]);
      tx.teacherSubjectQualification.findMany.mockResolvedValue([
        { userId: S, subjectId: 'ma', minGradeLevel: 7, maxGradeLevel: 9, kind: 'LEGITIMATION', validFrom: null, validTo: null },
      ]);
      expect(await ofDay(WED)).toEqual([[LW, S]]);
    });

    it('does not move a pool the school uses last ahead of a colleague', async () => {
      onMonday(T);
      tx.substitutePoolMember.findMany.mockResolvedValue([{ userId: T }]);
      tx.substituteAvailability.findMany.mockResolvedValue([
        { userId: T, startTime: new Date('1970-01-01T00:00:00Z'), endTime: new Date('1970-01-01T23:00:00Z') },
      ]);
      expect(await ofDay(WED)).toEqual([[LW, S]]);
    });

    it('is not given to who would go over their target with the lesson', async () => {
      onMonday(T);
      tx.teacherEmployment.findMany.mockResolvedValue([
        { userId: T, employmentPercent: 100, reductionPercent: 0, contractKind: 'FERIE', teachingTargetMinutesPerWeek: 30, signature: null },
      ]);
      expect(await ofDay(WED)).toEqual([[LW, S]]);
    });

    it('F3: a row shows the count, and why no förtur was given, among its three reasons', async () => {
      onMonday(T);
      tx.teacherEmployment.findMany.mockResolvedValue([
        { userId: T, employmentPercent: 100, reductionPercent: 0, contractKind: 'FERIE', teachingTargetMinutesPerWeek: 30, signature: null },
      ]);
      // T alone: chosen by the score although over the target, and T has 7a on Monday.
      const [item] = (await service.proposal(WED, [A, B, S], testUser())).items;
      expect(item!.userId).toBe(T);
      // proposal-rows.tsx shows reasons.slice(0, 3).
      const shown = item!.reasons.slice(0, 3).map((reason) => reason.code);
      expect(shown).toEqual(expect.arrayContaining(['OVER_TARGET', 'HAS_GROUP_LESSONS']));
    });

    it('proposes no lesson that has ended', async () => {
      cover.now.mockReturnValue(new Date(`${WED}T12:00:00.000Z`));
      expect(await ofDay(WED)).toEqual([]);
      expect(picked(await week([A, B])).map(([date]) => date)).toEqual([THU]);
    });

    it('is the new vikarie’s on a lesson whose vikarie is away, and not the away one’s', async () => {
      // S stood in for A on Wednesday and is away: the row proposed is S's. B gets it by id, and has then the group's lesson on Thursday too, although B has
      // one cover by then and S none.
      lessons = [
        { id: LW, date: WED, teachers: [S] },
        { id: LT, date: THU, teachers: [A] },
      ];
      absences = [
        { id: ABS_A, userId: A, date: WED },
        { id: ABS_B, userId: S, date: WED },
        { id: ABS_C, userId: A, date: THU },
      ];
      alsoStanding(S, LW, WED);
      const rowsOf = tx.$queryRaw.getMockImplementation()!;
      tx.$queryRaw.mockImplementation(async (statement: unknown) => {
        const rows = (await rowsOf(statement)) as ({ lessonId: string } & Record<string, unknown>)[];
        const onWednesday = rows.filter((row) => row.lessonId === LW).map((row) => ({ ...row, teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }));
        if (onWednesday.length === 0) return rows;
        return [
          ...onWednesday,
          { ...onWednesday[0]!, absenceId: ABS_A, absentTeacherId: A, isLive: false, decisionId: 'd', decision: 'SUBSTITUTE', removedTeachers: [{ teacherId: A, role: 'LEAD' }] },
          ...rows.filter((row) => row.lessonId !== LW),
        ];
      });
      const answer = await week();
      expect(picked(answer)).toEqual([
        [WED, LW, B],
        [THU, LT, B],
      ]);
      expect(counts(answer)).toEqual([1, 1]);
    });

    it('carries a pick of an earlier day to the same person’s later ones', async () => {
      // A is away Wednesday and Thursday: S gets Wednesday by id, and then Thursday although S has one cover by then.
      lessons = [
        { id: LW, date: WED, teachers: [A] },
        { id: LT, date: THU, teachers: [A] },
      ];
      absences = [
        { id: ABS_A, userId: A, date: WED },
        { id: ABS_B, userId: A, date: THU },
      ];
      const answer = await week([A, B]);
      expect(picked(answer)).toEqual([
        [WED, LW, S],
        [THU, LT, S],
      ]);
      expect(answer.items.map((item) => item.reasons[0])).toEqual([counted(1), counted(1)]);
    });

    it('counts a pick on an earlier day in the week, and in the term only when the day is the same term’s', async () => {
      cover.now.mockReturnValue(new Date('2026-12-30T05:00:00.000Z'));
      const [EVE, NEW_YEAR] = ['2026-12-31', '2027-01-01'];
      lessons = [
        { id: LW, date: EVE, teachers: [A] },
        { id: LT, date: NEW_YEAR, teachers: [B] },
      ];
      absences = [
        { id: ABS_A, userId: A, date: EVE },
        { id: ABS_B, userId: B, date: NEW_YEAR },
      ];
      const answer = await week([A, B, T], NEW_YEAR);
      expect(picked(answer)).toEqual([
        [EVE, LW, S],
        [NEW_YEAR, LT, S],
      ]);
      const counted = answer.items[1]!.reasons.filter((reason) => reason.code.startsWith('COUNTER_'));
      expect(counted.map((reason) => [reason.code, reason.params])).toEqual([['COUNTER_WEEK', { count: 1 }]]);
    });

    it('records the substitutes it would book as EMPLOYMENT, and writes nothing', async () => {
      await week([A, B]);
      expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', ids: [S, T], channel: 'WEB' }]);
      expect(cover.decideInTransaction).not.toHaveBeenCalled();
    });

    it('a teacher whose one teaching day the week has used up is not proposed for a second, and apply refuses the later row by name', async () => {
      oneDay = [S];
      // S is proposed on Wednesday, which is then their day: Thursday goes to T.
      const answer = await week([A, B]);
      expect(picked(answer)).toEqual([
        [WED, LW, S],
        [THU, LT, T],
      ]);
      const both = [
        { lessonId: LT, absenceId: ABS_B, userId: S },
        { lessonId: LW, absenceId: ABS_A, userId: S },
      ];
      await expect(service.applyWeek(WED, { basis: answer.basis, items: both }, testUser())).rejects.toMatchObject({
        response: { code: 'COVER_PROPOSAL_STALE', params: { lessonId: LT, date: THU } },
      });
      expect(cover.decideInTransaction).not.toHaveBeenCalled();
    });

    it('a day whose every lesson has gone to a vikarie is no teaching day of the absent teacher’s, in the proposal and in the apply', async () => {
      // A is away on Wednesday only and teaches nothing else this week; one teaching day is what A's post has.
      oneDay = [A];
      const answer = await week([B, S, T]);
      // Nobody but A is left to ask: not for their own Wednesday, and for Thursday once it is somebody else's.
      expect(picked(answer)).toEqual([]);
      const theirs = await week([B, T]);
      expect(picked(theirs)).toEqual([
        [WED, LW, S],
        [THU, LT, A],
      ]);
      await expect(
        service.applyWeek(
          WED,
          { basis: theirs.basis, items: theirs.items.map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId })) },
          testUser(),
        ),
      ).resolves.toEqual({ applied: 2 });
      // Thursday alone, with Wednesday not among the rows, is a second day.
      await expect(
        service.applyWeek(WED, { basis: theirs.basis, items: [{ lessonId: LT, absenceId: ABS_B, userId: A }] }, testUser()),
      ).rejects.toMatchObject({ response: { params: { lessonId: LT, date: THU } } });
    });

    it('leaves a row with a question still out to whoever was asked, and names them', async () => {
      tx.coverRequestLesson.findMany.mockResolvedValue([
        { absenceId: ABS_A, calendarLessonId: LW, request: { recipients: [{ userId: T }, { userId: S }] } },
        // Everybody has said no to this one: nobody is asked, and it is distributed.
        { absenceId: ABS_B, calendarLessonId: LT, request: { recipients: [] } },
      ]);
      const answer = await week([A, B]);
      expect(answer.asked).toEqual([{ date: WED, lessonId: LW, absenceId: ABS_A, userIds: [S, T] }]);
      expect(picked(answer)).toEqual([[THU, LT, S]]);
      expect(answer.rows).toBe(1);
      expect(tx.coverRequestLesson.findMany.mock.calls[0]![0].where).toEqual({
        open: true,
        calendarLessonId: { in: [LW, LT] },
        request: { status: 'OPEN', expiresAt: { gt: NOW } },
      });
    });

    it('proposes nothing above 100 rows, and says how many there are', async () => {
      const many = (count: number) =>
        Array.from({ length: count }, (_, n) => ({
          id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
          date: THU,
          teachers: [B],
        }));
      lessons = many(101);
      const over = await week([A, B]);
      expect(over).toMatchObject({ rows: 101, cap: 100, items: [], unassigned: [], basis: [] });
      expect(tx.calendarLessonTeacher.findMany).not.toHaveBeenCalled();
      lessons = many(100);
      const at_ = await week([A, B]);
      expect(at_.rows).toBe(100);
      expect(at_.items.length + at_.unassigned.length).toBe(100);
    });

    it('has nothing to look at in a week that has gone by, and nothing to fingerprint in one with no open row', async () => {
      await expect(week([], '2026-10-07')).resolves.toMatchObject({ rows: 0, basis: [], items: [] });
      expect(tx.$queryRaw).not.toHaveBeenCalled();
      lessons = [];
      await expect(week()).resolves.toMatchObject({ rows: 0, basis: [], items: [] });
    });

    const rows = [
      { lessonId: LW, absenceId: ABS_A, userId: S },
      { lessonId: LT, absenceId: ABS_B, userId: T },
    ];

    it('apply locks every day it was given, in date order, and writes every row in one transaction', async () => {
      const { basis } = await week([A, B]);
      tx.$executeRaw.mockClear();
      await expect(service.applyWeek(MON, { basis: [...basis].reverse(), items: rows }, testUser())).resolves.toEqual({ applied: 2 });
      const dayLocks = tx.$executeRaw.mock.calls
        .map(([sql]) => sql as unknown as { sql: string; values: unknown[] })
        .filter((sql) => sql.sql.includes("'cover:'"));
      expect(dayLocks.map((sql) => sql.values.find((value) => /^\d{4}-/.test(String(value))))).toEqual(basis.map((entry) => entry.date));
      expect(cover.write).toHaveBeenCalledTimes(1);
      expect(cover.decideInTransaction.mock.calls.map(([, args]) => [args.lessonId, args.substituteId, args.expected])).toEqual([
        [LW, S, 'OPEN'],
        [LT, T, 'OPEN'],
      ]);
      expect(cover.tellWithin).toHaveBeenCalledTimes(1);
      expect(cover.afterCommit).toHaveBeenCalledTimes(1);
    });

    it('apply writes nothing when a day with a ticked row has moved, and names the first that has', async () => {
      const { basis } = await week([A, B]);
      lessons.push({ id: 'new', date: THU, teachers: [S], start: 12 }, { id: 'newer', date: WED, teachers: [S], start: 12 });
      await expect(service.applyWeek(WED, { basis, items: rows }, testUser())).rejects.toMatchObject({
        response: { code: 'COVER_PROPOSAL_STALE', params: { date: WED } },
      });
      expect(cover.decideInTransaction).not.toHaveBeenCalled();
    });

    it('apply compares no day that has no ticked row: one without any row, and one whose row was unticked', async () => {
      const { basis } = await week([A, B]);
      lessons.push({ id: 'new', date: '2026-10-16', teachers: [S] }, { id: 'newer', date: WED, teachers: [S], start: 12 });
      await expect(service.applyWeek(WED, { basis, items: [rows[1]!] }, testUser())).resolves.toEqual({ applied: 1 });
    });

    it('a colleague who is asked is busy at that lesson’s time, and is not proposed another then', async () => {
      lessons = [
        { id: LW, date: WED, teachers: [A] },
        { id: LT, date: WED, teachers: [B] },
      ];
      absences = [
        { id: ABS_A, userId: A, date: WED },
        { id: ABS_B, userId: B, date: WED },
      ];
      tx.coverRequestLesson.findMany.mockResolvedValue([{ absenceId: ABS_A, calendarLessonId: LW, request: { recipients: [{ userId: S }] } }]);
      const answer = await week([A, B]);
      expect(answer.asked.map((entry) => entry.userIds)).toEqual([[S]]);
      expect(picked(answer)).toEqual([[WED, LT, T]]);
      // The day's proposal is as it was: the asked row is proposed there too.
      expect((await service.proposal(WED, [A, B], testUser())).items).toHaveLength(2);
    });

    it('who is asked counts that lesson in the rules of the week, and not as a cover they have', async () => {
      tx.coverRequestLesson.findMany.mockResolvedValue([{ absenceId: ABS_A, calendarLessonId: LW, request: { recipients: [{ userId: S }] } }]);
      // S is first by id: still first for Thursday, with no cover counted for the question.
      const ranked = await week([A, B]);
      expect(picked(ranked)).toEqual([[THU, LT, S]]);
      expect(ranked.items[0]!.reasons.filter((reason) => reason.code.startsWith('COUNTER_'))).toEqual([]);
      // With one teaching day a week, Wednesday's question takes it.
      oneDay = [S];
      expect(picked(await week([A, B]))).toEqual([[THU, LT, T]]);
    });

    it('apply refuses a row a question has gone out about since the proposal, and names its day', async () => {
      const { basis } = await week([A, B]);
      tx.coverRequestLesson.findMany.mockResolvedValue([{ absenceId: ABS_B, calendarLessonId: LT, request: { recipients: [{ userId: S }] } }]);
      await expect(service.applyWeek(WED, { basis, items: rows }, testUser())).rejects.toMatchObject({
        response: { code: 'COVER_PROPOSAL_STALE', params: { date: THU } },
      });
      expect(cover.decideInTransaction).not.toHaveBeenCalled();
      // A question about a row that is not ticked stops nothing.
      await expect(service.applyWeek(WED, { basis, items: [rows[0]!] }, testUser())).resolves.toEqual({ applied: 1 });
    });

    it('the absent teacher’s week is lighter by the lesson an earlier day took, when they are ranked on a later one', async () => {
      tx.teacherEmployment.findMany.mockResolvedValue([
        { userId: A, employmentPercent: 100, reductionPercent: 0, contractKind: 'FERIE', teachingTargetMinutesPerWeek: 900, signature: null },
      ]);
      const answer = await week([B]);
      expect(picked(answer)).toEqual([
        [WED, LW, S],
        [THU, LT, A],
      ]);
      expect(answer.items[1]!.reasons.find((reason) => reason.code === 'UNDER_TARGET')?.params).toEqual({ minutes: 900 });
    });

    it('apply, pressed again after a lost answer, is done when every row is already this administrator’s decision', async () => {
      const { basis } = await week([A, B]);
      tx.teacherAbsenceCover.findMany.mockImplementation(async (query: { where?: { decidedByUserId?: unknown } }) =>
        query.where && 'decidedByUserId' in query.where
          ? rows.map((row) => ({ absenceId: row.absenceId, calendarLessonId: row.lessonId, substituteId: row.userId }))
          : [{ id: 'd', absenceId: ABS_A, calendarLessonId: LW, decision: 'SUBSTITUTE', substituteId: S }],
      );
      await expect(service.applyWeek(WED, { basis, items: rows }, testUser())).resolves.toEqual({ applied: 0, alreadyApplied: 2 });
      expect(cover.decideInTransaction).not.toHaveBeenCalled();
    });

    it('apply refuses a row on a day it was given no basis for, and a basis that is not one line per day of the week', async () => {
      const { basis } = await week([A, B]);
      await expect(
        service.applyWeek(WED, { basis: basis.filter((entry) => entry.date !== THU), items: rows }, testUser()),
      ).rejects.toMatchObject({ response: { code: 'COVER_PROPOSAL_STALE', params: { lessonId: LT } } });
      for (const wrong of [[...basis, basis[0]!], [{ date: '2026-10-19', basis: basis[0]!.basis }], [{ date: '2026-10-11', basis: basis[0]!.basis }]]) {
        await expect(service.applyWeek(WED, { basis: wrong, items: rows }, testUser())).rejects.toMatchObject({
          status: 400,
          response: { code: 'COVER_RANGE' },
        });
      }
      expect(cover.decideInTransaction).not.toHaveBeenCalled();
    });

    // GRANSKNING G5b: det mutanterna m22, m26 och m09 visar att inget prov håller. Gröna på den riktiga koden.
    it('H1 (m22): every colleague a question is out to is busy, not only the first', async () => {
      lessons = [
        { id: LW, date: WED, teachers: [A] },
        { id: LT, date: WED, teachers: [B] },
      ];
      absences = [
        { id: ABS_A, userId: A, date: WED },
        { id: ABS_B, userId: B, date: WED },
      ];
      tx.coverRequestLesson.findMany.mockResolvedValue([{ absenceId: ABS_A, calendarLessonId: LW, request: { recipients: [{ userId: S }, { userId: T }] } }]);
      const answer = await week([A, B]);
      expect(picked(answer)).toEqual([]);
    });

    it('H2 (m26): who is asked about two lessons is busy at both', async () => {
      const [LW2, LT2] = ['33333333-3333-4333-8333-333333333333', '77777777-7777-4777-8777-777777777777'];
      lessons = [
        { id: LW, date: WED, teachers: [A] },
        { id: LW2, date: WED, teachers: [A], start: 10 },
        { id: LT, date: WED, teachers: [B] },
        { id: LT2, date: WED, teachers: [B], start: 10 },
      ];
      absences = [
        { id: ABS_A, userId: A, date: WED },
        { id: ABS_B, userId: B, date: WED },
      ];
      tx.coverRequestLesson.findMany.mockResolvedValue(
        [LW, LW2].map((calendarLessonId) => ({ absenceId: ABS_A, calendarLessonId, request: { recipients: [{ userId: S }] } })),
      );
      const answer = await week([A, B, T]);
      expect(picked(answer)).toEqual([]);
    });

    it('H3 (m09): a vikarie who is away has that cover taken off their counter for the later days', async () => {
      // S stands on Wednesday's lesson as a vikarie and is away that day; it is S's one cover this week.
      lessons[0] = { id: LW, date: WED, teachers: [S] };
      absences = [
        { id: ABS_A, userId: S, date: WED },
        { id: ABS_B, userId: B, date: THU },
      ];
      const rowsOf = tx.$queryRaw.getMockImplementation()!;
      tx.$queryRaw.mockImplementation(async (statement: unknown) =>
        ((await rowsOf(statement)) as { lessonId: string; teachers: { teacherId: string; role: string }[] }[]).map((row) =>
          row.lessonId === LW ? { ...row, teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] } : row,
        ),
      );
      const teacherRows = tx.calendarLessonTeacher.findMany.getMockImplementation()!;
      tx.calendarLessonTeacher.findMany.mockImplementation(async (query: { where: { role?: string } }) =>
        query.where.role === 'SUBSTITUTE'
          ? [{ teacherId: S, calendarLesson: { date: day(WED), startsAt: at(WED, 8), endsAt: at(WED, 9) } }]
          : teacherRows(query),
      );
      const answer = await week([A, B]);
      expect(picked(answer)).toEqual([
        [WED, LW, T],
        [THU, LT, S],
      ]);
      expect(answer.items[1]!.reasons.filter((reason) => reason.code.startsWith('COUNTER_'))).toEqual([]);
    });
  });
});
