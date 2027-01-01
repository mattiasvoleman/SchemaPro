import { ConflictException } from '@nestjs/common';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { PrismaService } from '../database/prisma.service';
import { constraintsOfYear } from '../staffing/duty-slot-year';
import * as rules from './supervision-proposal';
import { SUPERVISION_GAP_FILLED, SUPERVISION_PROPOSAL_STALE, SupervisionProposalService } from './supervision-proposal.service';

/**
 * Föreslå rastvakter (G4): how the rows become what the proposal asks, the
 * locks and the all-or-none of the batch, and what Ångra leaves.
 *
 * One rast, Mondays 10.00–10.20, on one yard that needs one guard, in a läsår
 * from 17 August 2026 to 11 June 2027; "today" is Friday 1 January 2027.
 */

const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const GARDEN = '50000000-0000-4000-8000-000000000001';
const HALL = '50000000-0000-4000-8000-000000000002';
const ANNA = '70000000-0000-4000-8000-000000000001';
const BO = '70000000-0000-4000-8000-000000000002';
const CARIN = '70000000-0000-4000-8000-000000000003';
const DAN = '70000000-0000-4000-8000-000000000004';
const NOW = new Date('2027-01-01T08:00:00.000Z');

const time = (value: string) => new Date(`1970-01-01T${value}:00.000Z`);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const YEAR = { startDate: day('2026-08-17'), endDate: day('2027-06-11') };

const rota = (shift: Record<string, unknown> | null = null) => ({
  areaId: GARDEN,
  name: 'Skolgården',
  siteId: null,
  minGradeLevel: null,
  maxGradeLevel: null,
  duringRasts: true,
  duringLunch: false,
  guardsNeeded: 1,
  countsAsTeaching: false,
  shiftCount: shift ? 1 : 0,
  shiftId: null,
  userId: null,
  dayOfWeek: null,
  startTime: null,
  endTime: null,
  validFrom: null,
  validTo: null,
  note: null,
  inactiveFrom: null,
  ...shift,
});
const pass = (userId: string, start: string, end: string, dayOfWeek: number, id = `pass-${userId}-${dayOfWeek}-${start}`) => ({
  shiftId: id,
  userId,
  dayOfWeek,
  startTime: time(start),
  endTime: time(end),
});
const person = (id: string, firstName: string) => ({ id, firstName, lastName: 'Test' });
const lesson = (teacherId: string, start: string, end: string, rest: Record<string, unknown> = {}) => ({
  teacherId,
  coTeacherId: null,
  dayOfWeek: 1,
  startTime: time(start),
  endTime: time(end),
  startDate: null,
  endDate: null,
  recurrence: 'ALL_WEEKS',
  room: null,
  ...rest,
});
const closed = (userId: string, start: string, end: string, rest: Record<string, unknown> = {}) => ({
  id: `closed-${userId}-${start}`,
  userId,
  dayOfWeek: 1,
  date: null,
  startTime: time(start),
  endTime: time(end),
  ...rest,
});
const duty = (userId: string, rest: Record<string, unknown> = {}) => ({
  userId,
  kind: 'OTHER',
  minutesPerWeek: 60,
  countsAsTeaching: false,
  validFrom: null,
  validTo: null,
  slots: [],
  ...rest,
});
const row = (userId: string, rest: Record<string, unknown> = {}) => ({
  areaId: GARDEN,
  userId,
  dayOfWeek: 1,
  startTime: '10:00',
  endTime: '10:20',
  validFrom: '2027-01-04',
  validTo: null,
  ...rest,
});

describe('SupervisionProposalService', () => {
  let tx: TxMock;
  let service: SupervisionProposalService;
  let rotaRows: unknown[];
  /** Every raw statement and write in the order they were sent, by a short name. */
  let sent: string[];
  /** The huvudman's other schools, and a shared teacher's lessons there. */
  let siblings: unknown[];
  let elsewhere: unknown[];

  beforeEach(() => {
    siblings = [];
    elsewhere = [];
    tx = createTxMock();
    service = new SupervisionProposalService(createPrismaMock(tx) as unknown as PrismaService);
    rotaRows = [rota()];
    sent = [];
    tx.$queryRaw.mockImplementation((statement: TemplateStringsArray | { strings: string[] }) => {
      const text = ('strings' in statement ? statement.strings : statement).join('?');
      if (text.includes('FROM "SupervisionAreas"')) return Promise.resolve((sent.push('rota'), rotaRows));
      if (text.includes('FROM "AcademicYears"')) return Promise.resolve((sent.push('year for share'), [YEAR]));
      if (text.includes('FOR NO KEY UPDATE')) return Promise.resolve((sent.push('staff row'), [{ role: 'TEACHER' }]));
      if (text.includes('app.sibling_schools()')) return Promise.resolve(siblings);
      if (text.includes('app.shared_teacher_busy(')) return Promise.resolve(elsewhere);
      return Promise.reject(new Error(`unexpected statement ${text}`));
    });
    tx.$executeRaw.mockImplementation((first: TemplateStringsArray | { strings: string[] }) => {
      const text = ('strings' in first ? first.strings : first).join('?');
      if (text.includes('cover-teacher')) sent.push('teacher locks');
      else if (text.includes('pg_advisory_xact_lock')) sent.push('schedule lock');
      return Promise.resolve(1);
    });
    tx.academicYear.findUnique.mockResolvedValue({ ...YEAR, gradeNumbering: null });
    tx.roomLoan.findMany.mockResolvedValue([]);
    tx.rast.findMany.mockResolvedValue([
      { name: 'Förmiddagsrast', minGradeLevel: 0, maxGradeLevel: 6, dayOfWeek: 1, startTime: time('10:00'), endTime: time('10:20') },
    ]);
    tx.lunchSetting.findUnique.mockResolvedValue(null);
    tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna')]);
    tx.supervisionShift.count.mockResolvedValue(0);
    tx.supervisionShift.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
      Promise.resolve((sent.push('create'), { id: `new-${data['userId']}`, createdAt: NOW, updatedAt: NOW, ...data })),
    );
  });

  const propose = () => service.proposal(YEAR_ID, testUser(), NOW);
  const batch = (...shifts: ReturnType<typeof row>[]) => service.createBatch({ academicYearId: YEAR_ID, shifts }, testUser(), NOW);
  const refused = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught as ConflictException,
    );
    expect(error).toBeInstanceOf(ConflictException);
    return error!.getResponse() as { code: string; params: Record<string, unknown> };
  };

  describe('proposal', () => {
    it('proposes the days ahead, with the dates the pass is written with, and writes nothing', async () => {
      expect(await propose()).toEqual({
        basis: 'ALL_TEACHERS',
        shifts: [
          {
            areaId: GARDEN,
            userId: ANNA,
            dayOfWeek: 1,
            startTime: '10:00',
            endTime: '10:20',
            validFrom: '2027-01-04',
            validTo: null,
            from: '2027-01-04',
            to: '2027-06-07',
            parts: [{ from: '2027-01-04', to: '2027-06-07' }],
            minutesBefore: 0,
            ramLeft: null,
          },
        ],
        unfilled: [],
      });
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
      expect(tx.user.findMany.mock.calls[0]![0].where.AND[1]).toEqual({ schoolId: SCHOOL_ID, isActive: true });
      // The posts were read and the names answered: EMPLOYMENT in the läslogg.
      expect(recordedReads(tx)).toEqual([expect.objectContaining({ kind: 'EMPLOYMENT', ids: [ANNA] })]);
    });

    it('leaves the whole stretch’s dates empty where it has not begun', async () => {
      const result = await service.proposal(YEAR_ID, testUser(), new Date('2026-08-01T08:00:00.000Z'));
      expect(result.shifts).toEqual([expect.objectContaining({ validFrom: null, validTo: null, from: '2026-08-17' })]);
    });

    it('says why each teacher was stopped: a lesson, a closed time, away for most of the days, and a vikarie pass', async () => {
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo'), person(CARIN, 'Carin'), person(DAN, 'Dan')]);
      tx.masterLesson.findMany.mockResolvedValue([lesson(DAN, '09:00', '10:00'), lesson(ANNA, '10:10', '11:00')]);
      tx.availabilityConstraint.findMany.mockResolvedValue([closed(BO, '08:00', '16:00')]);
      tx.teacherAbsence.findMany.mockResolvedValue([
        { userId: CARIN, startsAt: new Date('2026-12-31T23:00:00.000Z'), endsAt: new Date('2027-06-30T22:00:00.000Z') },
      ]);
      // 10.00 in Stockholm in January is 09.00 UTC.
      tx.supervisionCover.findMany.mockResolvedValue([
        { substituteId: DAN, date: day('2027-01-11'), startsAt: new Date('2027-01-11T09:00:00.000Z'), endsAt: new Date('2027-01-11T09:20:00.000Z') },
      ]);
      const result = await propose();
      expect(result.shifts).toEqual([]);
      expect(result.unfilled).toEqual([expect.objectContaining({ missing: 1, reasons: { LESSON: 1, CLOSED: 1, AWAY: 1, PASS: 1 } })]);
      // The absent teacher's absence shaped the answer.
      expect(recordedReads(tx).map((read) => [read.kind, read.ids])).toContainEqual(['STAFF_ABSENCES', [CARIN]]);
    });

    it('reads a closed time of one date as that date’s absence, not as a closed weekday', async () => {
      tx.availabilityConstraint.findMany.mockResolvedValue([closed(ANNA, '09:00', '11:00', { dayOfWeek: null, date: day('2027-01-11') })]);
      expect((await propose()).shifts).toEqual([expect.objectContaining({ userId: ANNA })]);
    });

    it('counts an uppdrag’s fixed time as work while the uppdrag runs, and as closed time after', async () => {
      tx.masterLesson.findMany.mockResolvedValue([lesson(ANNA, '10:20', '11:30')]);
      tx.availabilityConstraint.findMany.mockResolvedValue([closed(ANNA, '06:00', '09:50', { id: 'slot' })]);
      tx.teacherDuty.findMany.mockResolvedValue([duty(ANNA, { slots: [{ availabilityConstraintId: 'slot' }] })]);
      expect((await propose()).unfilled).toEqual([expect.objectContaining({ reasons: { RAST: 1 } })]);

      tx.teacherDuty.findMany.mockResolvedValue([duty(ANNA, { validTo: day('2026-12-31'), slots: [{ availabilityConstraintId: 'slot' }] })]);
      expect((await propose()).shifts).toEqual([expect.objectContaining({ userId: ANNA })]);
    });

    it('proposes nobody who is at another school of the huvudman then, and reads no other school’s times where there is none', async () => {
      expect((await propose()).shifts).toHaveLength(1);
      siblings = [{ school_id: 'other', name: 'Grannskolan' }];
      elsewhere = [
        {
          teacher_id: ANNA,
          school_id: 'other',
          day_of_week: 1,
          start_time: time('09:00'),
          end_time: time('10:00'),
          recurrence: 'ALL_WEEKS',
          start_date: YEAR.startDate,
          end_date: YEAR.endDate,
          // The walk back keeps them until 10.15.
          travel_minutes: 15,
        },
      ];
      const result = await propose();
      expect(result.unfilled).toEqual([expect.objectContaining({ reasons: { OTHER_SCHOOL: 1 } })]);
      // The times only: nothing of the other school is in the answer.
      expect(JSON.stringify(result)).not.toContain('Grannskolan');
      expect((await refused(batch(row(ANNA)))).params).toMatchObject({ reason: 'OTHER_SCHOOL' });
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
    });

    it('proposes within the uppdrag Rastvakt’s own fixed time', async () => {
      tx.availabilityConstraint.findMany.mockResolvedValue([closed(ANNA, '09:50', '10:30', { id: 'slot' })]);
      tx.teacherDuty.findMany.mockResolvedValue([duty(ANNA, { kind: 'RASTVAKT', slots: [{ availabilityConstraintId: 'slot' }] })]);
      expect((await propose()).shifts).toEqual([expect.objectContaining({ userId: ANNA })]);
      expect((await batch(row(ANNA))).shifts).toHaveLength(1);
      // Any other uppdrag's time stops the pass.
      tx.teacherDuty.findMany.mockResolvedValue([duty(ANNA, { slots: [{ availabilityConstraintId: 'slot' }] })]);
      expect((await propose()).unfilled).toEqual([expect.objectContaining({ reasons: { CLOSED: 1 } })]);
    });

    it('asks only the teachers with the uppdrag Rastvakt, and says what was left of the ram', async () => {
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      tx.teacherDuty.findMany.mockResolvedValue([duty(BO, { kind: 'RASTVAKT', minutesPerWeek: 45 })]);
      const result = await propose();
      expect(result).toMatchObject({ basis: 'UPPDRAG', shifts: [{ userId: BO, ramLeft: 45, minutesBefore: 0 }] });
    });

    it('divides the minutes already held by the tjänstgöringsgrad in force today', async () => {
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      // Anna holds 20 minutes on a Tuesday and Bo 30 on a Wednesday.
      rotaRows = [rota(pass(ANNA, '10:00', '10:20', 2)), rota(pass(BO, '10:00', '10:30', 3))];
      tx.teacherEmployment.findMany.mockResolvedValue([
        { id: 'a', userId: ANNA, employmentPercent: 100, reductionPercent: 0, teachingTargetMinutesPerWeek: null },
        { id: 'b', userId: BO, employmentPercent: 100, reductionPercent: 0, teachingTargetMinutesPerWeek: null },
      ]);
      tx.teacherEmploymentPeriod.findMany.mockResolvedValue([
        { employmentId: 'a', validFrom: day('2027-01-01'), validTo: null, employmentPercent: 50, reductionPercent: 0, teachingTargetMinutesPerWeek: null },
      ]);
      // 20 / 50 is more than 30 / 100: Bo.
      expect((await propose()).shifts).toEqual([expect.objectContaining({ userId: BO, minutesBefore: 30 })]);
    });

    it('reads the closed times of this year’s uppdrag alone', async () => {
      await propose();
      expect(tx.availabilityConstraint.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ AND: [constraintsOfYear(YEAR_ID)] }) }),
      );
    });

    it('keeps a teacher’s own lunch where the work rules give one', async () => {
      // Her window holds one lunch, and the rast is in the middle of it.
      tx.teacherWorkRule.findMany.mockResolvedValue([{ userId: ANNA, lunchMinutes: 30, lunchStartTime: time('09:50'), lunchEndTime: time('10:30') }]);
      expect((await propose()).unfilled).toEqual([expect.objectContaining({ reasons: { LUNCH: 1 } })]);
      expect((await refused(batch(row(ANNA)))).params).toMatchObject({ reason: 'LUNCH' });
    });

    it('holds the teacher’s own lunch at its own length', async () => {
      // 09.30–10.40 around the rast: 30 minutes fit before it, 45 do not.
      tx.teacherWorkRule.findMany.mockResolvedValue([{ userId: ANNA, lunchMinutes: 45, lunchStartTime: time('09:30'), lunchEndTime: time('10:40') }]);
      expect((await propose()).unfilled).toEqual([expect.objectContaining({ reasons: { LUNCH: 1 } })]);
    });

    it('counts the first and the last date an absence touches', async () => {
      // Twelve of the twenty-three Mondays ahead, the first from nine o’clock and the last until one: without either it is not most of them.
      tx.teacherAbsence.findMany.mockResolvedValue([
        { userId: ANNA, startsAt: new Date('2027-01-04T08:00:00.000Z'), endsAt: new Date('2027-03-22T12:00:00.000Z') },
      ]);
      expect((await propose()).unfilled).toEqual([expect.objectContaining({ reasons: { AWAY: 1 } })]);
    });

    it('asks a vikariepool member only with a tjänst or the uppdrag Rastvakt', async () => {
      tx.substitutePoolMember.findMany.mockResolvedValue([{ userId: ANNA }]);
      expect(await propose()).toMatchObject({ shifts: [], unfilled: [expect.objectContaining({ reasons: {} })] });
      tx.teacherEmployment.findMany.mockResolvedValue([{ id: 'a', userId: ANNA, employmentPercent: 50, reductionPercent: 0, teachingTargetMinutesPerWeek: null }]);
      expect((await propose()).shifts).toHaveLength(1);
      tx.teacherEmployment.findMany.mockResolvedValue([]);
      tx.teacherDuty.findMany.mockResolvedValue([duty(ANNA, { kind: 'RASTVAKT' })]);
      expect((await propose()).shifts).toHaveLength(1);
      // An uppdrag that has ended is not having it.
      tx.teacherDuty.findMany.mockResolvedValue([duty(ANNA, { kind: 'RASTVAKT', validTo: day('2026-12-20') })]);
      expect((await propose()).shifts).toEqual([]);
    });

    it('lets an uppdrag Rastvakt’s time close nothing outside its dates', async () => {
      tx.availabilityConstraint.findMany.mockResolvedValue([closed(ANNA, '10:00', '10:20', { id: 'autumn' }), closed(ANNA, '10:00', '10:20', { id: 'spring' })]);
      tx.teacherDuty.findMany.mockResolvedValue([
        duty(ANNA, { kind: 'RASTVAKT', validTo: day('2027-01-08'), slots: [{ availabilityConstraintId: 'autumn' }] }),
        duty(ANNA, { kind: 'RASTVAKT', validFrom: day('2027-01-11'), slots: [{ availabilityConstraintId: 'spring' }] }),
      ]);
      // One row of the two parts: had either been refused there would be one without a proposal.
      expect(await propose()).toMatchObject({ shifts: [{ userId: ANNA, from: '2027-01-04', to: '2027-06-07' }], unfilled: [] });
    });

    it('takes the passes already written from the uppdrag’s time, and the batch asks the same', async () => {
      tx.teacherDuty.findMany.mockResolvedValue([duty(ANNA, { kind: 'RASTVAKT', minutesPerWeek: 45 })]);
      expect((await propose()).shifts).toEqual([expect.objectContaining({ ramLeft: 45 })]);
      // Thirty minutes on a Tuesday leave fifteen, and the rast is twenty.
      rotaRows = [rota(pass(ANNA, '10:00', '10:30', 2))];
      expect(await propose()).toMatchObject({ basis: 'UPPDRAG', shifts: [], unfilled: [expect.objectContaining({ reasons: { RAM: 1 } })] });
      expect((await refused(batch(row(ANNA)))).params).toMatchObject({ reason: 'RAM' });
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
    });

    it('counts the uppdrag from its first day to its last, and asks nobody without it while one runs', async () => {
      // From May: the Mondays before are a part of their own, with no time in it.
      tx.teacherDuty.findMany.mockResolvedValue([duty(ANNA, { kind: 'RASTVAKT', minutesPerWeek: 45, validFrom: day('2027-05-01') })]);
      expect(await propose()).toMatchObject({
        basis: 'UPPDRAG',
        shifts: [{ userId: ANNA, ramLeft: 45, from: '2027-05-03', to: '2027-06-07', validFrom: '2027-05-03', validTo: null }],
        unfilled: [{ from: '2027-01-04', to: '2027-04-26', reasons: { RAM: 1 } }],
      });
      // One that ends today still runs: nobody else is turned to.
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      tx.teacherDuty.findMany.mockResolvedValue([duty(BO, { kind: 'RASTVAKT', minutesPerWeek: 45, validTo: day('2027-01-01') })]);
      expect(await propose()).toMatchObject({ basis: 'UPPDRAG', shifts: [] });
      // And the batch refuses the one without it.
      expect((await refused(batch(row(ANNA)))).params).toMatchObject({ reason: 'RAM' });
    });

    it('counts a written pass as a pass in the way', async () => {
      rotaRows = [rota(), rota(pass(ANNA, '10:10', '10:30', 1))].map((entry, index) => (index === 1 ? { ...entry, areaId: HALL, name: 'Hallen', duringRasts: false } : entry));
      expect((await propose()).unfilled).toEqual([expect.objectContaining({ reasons: { PASS: 1 } })]);
    });

    it('sets no ceiling once every uppdrag Rastvakt has ended', async () => {
      tx.teacherDuty.findMany.mockResolvedValue([duty(ANNA, { kind: 'RASTVAKT', minutesPerWeek: 5, validTo: day('2026-12-20') })]);
      expect(await propose()).toMatchObject({ basis: 'ALL_TEACHERS', shifts: [{ userId: ANNA, ramLeft: null }] });
    });
  });

  describe('the parts a gap is cut in where the uppdrag Rastvakt change', () => {
    // Asked before the läsår: the whole of it is ahead.
    const EARLY = new Date('2026-08-01T08:00:00.000Z');
    const rasts = (days: readonly number[]) =>
      tx.rast.findMany.mockResolvedValue(
        days.map((dayOfWeek) => ({ name: 'Förmiddagsrast', minGradeLevel: 0, maxGradeLevel: 6, dayOfWeek, startTime: time('10:00'), endTime: time('10:20') })),
      );
    const rastvakt = (userId: string, minutesPerWeek: number, validFrom: string | null, validTo: string | null) =>
      duty(userId, { kind: 'RASTVAKT', minutesPerWeek, validFrom: validFrom && day(validFrom), validTo: validTo && day(validTo) });
    const proposed = (now = EARLY) => service.proposal(YEAR_ID, testUser(), now);
    const rowsOf = (result: Awaited<ReturnType<typeof proposed>>) =>
      result.shifts.map(({ areaId, userId, dayOfWeek, startTime, endTime, validFrom, validTo }) => ({ areaId, userId, dayOfWeek, startTime, endTime, validFrom, validTo }));
    const batchOf = (rows: ReturnType<typeof rowsOf>, now = EARLY) => service.createBatch({ academicYearId: YEAR_ID, shifts: rows }, testUser(), now);
    /** The batch takes the proposal as it stands: every row a pass. */
    const taken = async (result: Awaited<ReturnType<typeof proposed>>, now = EARLY) => {
      expect((await batchOf(rowsOf(result), now)).shifts).toHaveLength(result.shifts.length);
    };

    it('gives 20 minutes a week in an autumn of 20 and 100 in a spring of 100', async () => {
      rasts([1, 2, 3, 4, 5]);
      tx.teacherDuty.findMany.mockResolvedValue([rastvakt(ANNA, 20, null, '2026-12-31'), rastvakt(ANNA, 100, '2027-01-01', null)]);
      const result = await proposed();
      // Monday's two parts are hers: one pass all year. The other days have the spring's alone.
      expect(result.shifts.map((entry) => [entry.dayOfWeek, entry.from < '2027-01-01', entry.to > '2027-01-01', entry.ramLeft])).toEqual([
        [1, true, true, 20],
        [2, false, true, 80],
        [3, false, true, 60],
        [4, false, true, 40],
        [5, false, true, 20],
      ]);
      expect(result.unfilled.map((left) => [left.to < '2027-01-01', left.reasons])).toEqual([1, 2, 3, 4].map(() => [true, { RAM: 1 }]));
      await taken(result);
      // One more of the autumn's is one too many.
      const left = result.unfilled[0]!;
      const more = { ...rowsOf(result)[0]!, dayOfWeek: left.dayOfWeek, validTo: left.to };
      expect((await refused(batchOf([...rowsOf(result), more]))).params).toMatchObject({ row: 6, reason: 'RAM' });
    });

    it('proposes the autumn alone for an uppdrag of the autumn', async () => {
      tx.teacherDuty.findMany.mockResolvedValue([rastvakt(ANNA, 60, null, '2026-12-31')]);
      const result = await proposed();
      expect(result.shifts).toEqual([expect.objectContaining({ validFrom: null, validTo: '2026-12-28', from: '2026-08-17', to: '2026-12-28' })]);
      expect(result.unfilled).toEqual([expect.objectContaining({ from: '2027-01-04', to: '2027-06-07', reasons: { RAM: 1 } })]);
      await taken(result);
    });

    it('proposes from its first week for a teacher whose uppdrag starts in October', async () => {
      tx.teacherDuty.findMany.mockResolvedValue([rastvakt(ANNA, 60, '2026-10-15', null)]);
      const result = await proposed();
      expect(result.shifts).toEqual([expect.objectContaining({ validFrom: '2026-10-19', validTo: null, from: '2026-10-19', to: '2027-06-07' })]);
      expect(result.unfilled).toEqual([expect.objectContaining({ from: '2026-08-17', to: '2026-10-12', reasons: { RAM: 1 } })]);
      await taken(result);
    });

    it('hands the pass over where one uppdrag ends the day another starts', async () => {
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      tx.teacherDuty.findMany.mockResolvedValue([rastvakt(ANNA, 20, null, '2027-01-08'), rastvakt(BO, 20, '2027-01-09', null)]);
      const result = await proposed();
      expect(result.shifts.map((entry) => [entry.userId, entry.validFrom, entry.validTo])).toEqual([
        [ANNA, null, '2027-01-04'],
        [BO, '2027-01-11', null],
      ]);
      expect(result.unfilled).toEqual([]);
      await taken(result);
    });

    it('cuts nothing for an uppdrag that started before today', async () => {
      tx.teacherDuty.findMany.mockResolvedValue([rastvakt(ANNA, 60, '2026-10-15', null)]);
      const result = await proposed(NOW);
      expect(result.shifts).toEqual([expect.objectContaining({ validFrom: '2027-01-04', validTo: null })]);
      expect(result.unfilled).toEqual([]);
      await taken(result, NOW);
    });

    /** One teacher with an uppdrag of the autumn and a smaller one of the spring: both parts of Monday's rast are hers. */
    const bothTerms = () => tx.teacherDuty.findMany.mockResolvedValue([rastvakt(ANNA, 60, null, '2026-12-31'), rastvakt(ANNA, 40, '2027-01-01', null)]);

    it('says one pass where the same teacher has parts that follow on each other, and the batch writes one', async () => {
      bothTerms();
      const result = await proposed();
      expect(result).toEqual({
        basis: 'UPPDRAG',
        // The least left of the two: the ceiling holds in every week. The parts say their own dates, which is what the page counts its ticks on.
        shifts: [
          expect.objectContaining({
            userId: ANNA,
            validFrom: null,
            validTo: null,
            from: '2026-08-17',
            to: '2027-06-07',
            parts: [
              { from: '2026-08-17', to: '2026-12-28' },
              { from: '2027-01-04', to: '2027-06-07' },
            ],
            ramLeft: 40,
          }),
        ],
        unfilled: [],
      });
      await taken(result);
      expect(tx.supervisionShift.create).toHaveBeenCalledTimes(1);
      expect(tx.supervisionShift.create).toHaveBeenCalledWith({ data: expect.objectContaining({ validFrom: null, validTo: null }) });
    });

    /* Joining parts only changes how it is said: the oracle is the same proposal with every part a row of its own. */
    it('names the same teachers on the same dates, and misses as many, as the parts said one by one', async () => {
      const terms = [
        [null, null],
        [null, '2026-10-23'],
        ['2026-11-02', '2026-12-31'],
        ['2027-01-01', null],
        [null, '2026-12-31'],
        ['2026-11-02', null],
      ] as const;
      const dates = (from: string, to: string) => {
        const out: string[] = [];
        for (let date = from; date <= to; date = new Date(day(date).getTime() + 7 * 86_400_000).toISOString().slice(0, 10)) out.push(date);
        return out;
      };
      const said = (result: Awaited<ReturnType<typeof proposed>>) => ({
        shifts: result.shifts.flatMap((entry) => dates(entry.from, entry.to).map((date) => `${date} ${entry.startTime}-${entry.endTime} ${entry.userId}`)).sort(),
        unfilled: result.unfilled
          .flatMap((left) => dates(left.from, left.to).map((date) => `${date} ${left.startTime} ${left.missing} ${JSON.stringify(Object.entries(left.reasons).sort())}`))
          .sort(),
      });
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      let joined = 0;
      for (let seed = 1; seed <= 120; seed += 1) {
        let state = seed;
        const pick = (count: number) => (state = (state * 48271) % 2147483647) % count;
        const days = [1, 2, 3, 4, 5].filter(() => pick(2) === 0);
        rasts(days.length ? days : [1]);
        tx.teacherDuty.findMany.mockResolvedValue(
          [ANNA, BO].flatMap((userId) =>
            Array.from({ length: 1 + pick(2) }, () => {
              const [from, to] = terms[pick(terms.length)]!;
              return rastvakt(userId, [5, 20, 40, 100][pick(4)]!, from, to);
            }),
          ),
        );
        tx.schoolBreak.findMany.mockResolvedValue(
          pick(2) ? [{ startDate: day('2026-10-26'), endDate: day('2026-10-30'), minGradeLevel: null, maxGradeLevel: null }] : [],
        );
        tx.masterLesson.findMany.mockResolvedValue(pick(3) ? [] : [lesson(ANNA, '10:00', '11:00', { startDate: day('2027-02-01') })]);

        const result = await proposed();
        const apart = jest.spyOn(rules, 'inRuns').mockImplementation(<T,>(items: readonly T[]) => items.map((item) => [item]));
        const oneByOne = await proposed();
        apart.mockRestore();
        expect({ seed, ...said(result) }).toEqual({ seed, ...said(oneByOne) });
        await taken(result);
        joined += oneByOne.shifts.length + oneByOne.unfilled.length - result.shifts.length - result.unfilled.length;
      }
      // Or the comparison would be of two unjoined lists.
      expect(joined).toBeGreaterThan(50);
    });

    it('asks every part of such a pass when it is written', async () => {
      bothTerms();
      const rows = rowsOf(await proposed());
      // A lesson in the spring alone, given after the proposal.
      tx.masterLesson.findMany.mockResolvedValue([lesson(ANNA, '10:00', '11:00', { startDate: day('2027-02-01') })]);
      expect((await refused(batchOf(rows))).params).toMatchObject({ row: 1, reason: 'LESSON' });
      tx.masterLesson.findMany.mockResolvedValue([]);

      // The same rows twice: the parts have no place left the second time, nor has one part of them alone.
      expect(await refused(batchOf([...rows, ...rows]))).toMatchObject({ code: SUPERVISION_GAP_FILLED, params: { row: 2 } });
      const autumn = { ...rows[0]!, validTo: '2026-12-28' };
      expect(await refused(batchOf([...rows, autumn]))).toMatchObject({ code: SUPERVISION_GAP_FILLED, params: { row: 2 } });
      const spring = { ...rows[0]!, validFrom: '2027-01-04' };
      expect(await refused(batchOf([...rows, spring]))).toMatchObject({ code: SUPERVISION_GAP_FILLED, params: { row: 2 } });
      expect(await refused(batchOf([spring, ...rows]))).toMatchObject({ code: SUPERVISION_GAP_FILLED, params: { row: 2 } });

      // The spring's part filled by hand meanwhile: the row is no longer of a gap.
      rotaRows = [{ ...rota(pass(BO, '10:00', '10:20', 1, 'written')), validFrom: day('2027-01-04') }];
      expect(await refused(batchOf(rows))).toMatchObject({ code: SUPERVISION_GAP_FILLED, params: { row: 1 } });
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
    });

    /* A row that is two parts is asked about both, holds both, and counts both against the uppdrag. */
    it('asks and holds each part of a joined row, the first as well as the last', async () => {
      bothTerms();
      const [both] = rowsOf(await proposed());
      // A lesson in the autumn alone.
      tx.masterLesson.findMany.mockResolvedValue([lesson(ANNA, '10:00', '11:00', { endDate: day('2026-12-31') })]);
      expect((await refused(batchOf([both!]))).params).toMatchObject({ row: 1, reason: 'LESSON' });
      tx.masterLesson.findMany.mockResolvedValue([]);
      // The spring's uppdrag made smaller than the pass after the proposal.
      tx.teacherDuty.findMany.mockResolvedValue([rastvakt(ANNA, 60, null, '2026-12-31'), rastvakt(ANNA, 10, '2027-01-01', null)]);
      expect((await refused(batchOf([both!]))).params).toMatchObject({ row: 1, reason: 'RAM' });
      // A second row at the same time in the spring: the joined row's spring part is in its way.
      bothTerms();
      rotaRows = [rota(), { ...rota(), areaId: HALL, name: 'Hallen' }];
      const hall = { ...both!, areaId: HALL, validFrom: '2027-01-04' };
      expect((await refused(batchOf([both!, hall]))).params).toMatchObject({ row: 2, reason: 'PASS' });
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
    });

    it('says nobody once for parts that follow on each other with the same reasons', async () => {
      tx.teacherDuty.findMany.mockResolvedValue([rastvakt(ANNA, 5, null, '2026-12-31'), rastvakt(ANNA, 5, '2027-01-01', null)]);
      expect((await proposed()).unfilled).toEqual([expect.objectContaining({ from: '2026-08-17', to: '2027-06-07', missing: 1, reasons: { RAM: 1 } })]);
    });

    it('says a part of its own where more are missing than in the part before, for the same reasons', async () => {
      // Two guards. Anna is one of them in the autumn; in the spring she has a pass in the hall then, and nobody is left for either place.
      rotaRows = [
        { ...rota(), guardsNeeded: 2 },
        { ...rota(pass(ANNA, '10:00', '10:20', 1)), areaId: HALL, name: 'Hallen', duringRasts: false, validFrom: day('2027-01-04') },
      ];
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      tx.teacherDuty.findMany.mockResolvedValue([rastvakt(ANNA, 60, null, '2026-12-31'), rastvakt(ANNA, 61, '2027-01-01', null), rastvakt(BO, 5, null, null)]);
      expect((await proposed()).unfilled.map((left) => [left.from, left.to, left.missing, left.reasons])).toEqual([
        // The hardest first: the spring's two.
        ['2027-01-04', '2027-06-07', 2, { PASS: 1, RAM: 1 }],
        ['2026-08-17', '2026-12-28', 1, { PASS: 1, RAM: 1 }],
      ]);
    });

    it('joins nothing across a week that no part has', async () => {
      // An uppdrag to the Friday before höstlovet and one from the Monday after.
      tx.teacherDuty.findMany.mockResolvedValue([rastvakt(ANNA, 60, null, '2026-10-23'), rastvakt(ANNA, 60, '2026-11-02', null)]);
      tx.schoolBreak.findMany.mockResolvedValue([{ startDate: day('2026-10-26'), endDate: day('2026-10-30'), minGradeLevel: null, maxGradeLevel: null }]);
      const result = await proposed();
      expect(result.shifts.map((entry) => [entry.from, entry.to])).toEqual([
        ['2026-08-17', '2026-10-19'],
        ['2026-11-02', '2027-06-07'],
      ]);
      await taken(result);
      expect(await refused(batchOf([{ ...rowsOf(result)[0]!, validTo: null }]))).toMatchObject({ code: SUPERVISION_GAP_FILLED });
    });

    it('knows the other part again when one part has been written', async () => {
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      tx.teacherDuty.findMany.mockResolvedValue([rastvakt(ANNA, 20, null, '2027-01-08'), rastvakt(BO, 20, '2027-01-09', null)]);
      rotaRows = [rota(pass(ANNA, '10:00', '10:20', 1, 'written'))].map((entry) => ({ ...entry, validTo: day('2027-01-04') }));
      const result = await proposed();
      expect(result.shifts.map((entry) => [entry.userId, entry.validFrom, entry.validTo])).toEqual([[BO, '2027-01-11', null]]);
      await taken(result);
    });

    /* In a week where one uppdrag ends or starts on a weekday the ceiling differs between the days, so the order the passes are judged in matters. */
    it('takes a proposal with joined parts as it stands where an uppdrag ends in the middle of a week', async () => {
      const today = new Date('2026-12-19T08:00:00.000Z');
      tx.rast.findMany.mockResolvedValue(
        [1, 2, 3, 4, 5].map((dayOfWeek) => ({ name: 'Rast', minGradeLevel: 0, maxGradeLevel: 6, dayOfWeek, startTime: time('10:00'), endTime: time('10:15') })),
      );
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      // 20 minutes all year and 90 more from Tuesday 16 March to Tuesday 8 June; Bo for a week in June.
      tx.teacherDuty.findMany.mockResolvedValue([
        rastvakt(ANNA, 20, '2026-09-27', null),
        rastvakt(ANNA, 90, '2027-03-16', '2027-06-08'),
        rastvakt(BO, 30, '2027-06-01', '2027-06-09'),
      ]);
      await taken(await proposed(today), today);
    });

    it('takes a proposal of two guards as it stands where an uppdrag ends in the middle of a week', async () => {
      const today = new Date('2026-12-19T08:00:00.000Z');
      rotaRows = [{ ...rota(), guardsNeeded: 2 }];
      tx.rast.findMany.mockResolvedValue(
        [1, 2, 3, 4, 5].map((dayOfWeek) => ({ name: 'Rast', minGradeLevel: 0, maxGradeLevel: 6, dayOfWeek, startTime: time('10:00'), endTime: time('10:15') })),
      );
      const CIA = '33333333-3333-4333-8333-333333333399';
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo'), person(CIA, 'Cia')]);
      tx.teacherDuty.findMany.mockResolvedValue([
        rastvakt(ANNA, 20, '2026-09-27', null),
        rastvakt(ANNA, 90, '2027-03-16', '2027-06-08'),
        rastvakt(CIA, 20, '2026-09-27', null),
        rastvakt(CIA, 90, '2027-03-16', '2027-06-08'),
        rastvakt(BO, 30, '2027-06-01', '2027-06-09'),
      ]);
      await taken(await proposed(today), today);
    });

    it('says what has changed, not what the rows’ order alone would refuse', async () => {
      const today = new Date('2026-12-19T08:00:00.000Z');
      tx.rast.findMany.mockResolvedValue(
        [1, 2, 3, 4, 5].map((dayOfWeek) => ({ name: 'Rast', minGradeLevel: 0, maxGradeLevel: 6, dayOfWeek, startTime: time('10:00'), endTime: time('10:15') })),
      );
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      tx.teacherDuty.findMany.mockResolvedValue([
        rastvakt(ANNA, 20, '2026-09-27', null),
        rastvakt(ANNA, 90, '2027-03-16', '2027-06-08'),
        rastvakt(BO, 30, '2027-06-01', '2027-06-09'),
      ]);
      const rows = rowsOf(await proposed(today));
      // A lesson on Fridays, the fifth row's day. In the rows' order Thursday's pass is refused first, for the uppdrag, though it can be taken.
      tx.masterLesson.findMany.mockResolvedValue([lesson(ANNA, '10:00', '11:00', { dayOfWeek: 5 })]);
      await expect(batchOf(rows, today)).rejects.toMatchObject({ response: { params: { row: 5, reason: 'LESSON' } } });
    });
  });

  describe('createBatch', () => {
    it('takes the teachers’ locks, the schedule’s and the person’s before it reads, and writes the row on its weekday', async () => {
      const result = await batch(row(ANNA));
      expect(sent).toEqual(['teacher locks', 'schedule lock', 'staff row', 'year for share', 'rota', 'create']);
      expect(tx.supervisionShift.create).toHaveBeenCalledWith({
        data: {
          schoolId: SCHOOL_ID,
          academicYearId: YEAR_ID,
          areaId: GARDEN,
          userId: ANNA,
          dayOfWeek: 1,
          startTime: time('10:00'),
          endTime: time('10:20'),
          validFrom: day('2027-01-04'),
          validTo: null,
          note: null,
        },
      });
      expect(result.shifts).toEqual([expect.objectContaining({ id: `new-${ANNA}`, userId: ANNA, startTime: '10:00', validFrom: '2027-01-04', lessonClashes: [] })]);
    });

    it('writes nothing when one row can no longer be taken, and says which and why', async () => {
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      rotaRows = [{ ...rota(), guardsNeeded: 2 }];
      // A lesson Bo was given after the proposal.
      tx.masterLesson.findMany.mockResolvedValue([lesson(BO, '10:00', '11:00')]);
      const answer = await refused(batch(row(ANNA), row(BO)));
      expect(answer).toMatchObject({
        code: SUPERVISION_PROPOSAL_STALE,
        message: 'Läraren kan inte längre ta passet måndag 10:00–10:20 i Skolgården. Inget pass skapades; hämta förslaget på nytt.',
        params: { row: 2, reason: 'LESSON', area: 'Skolgården', day: 1, start: '10:00', end: '10:20' },
      });
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
    });

    it('refuses a gap somebody else filled meanwhile, and the second guard on a break that needs one', async () => {
      rotaRows = [rota(pass(BO, '10:00', '10:20', 1))];
      expect(await refused(batch(row(ANNA)))).toMatchObject({ code: SUPERVISION_GAP_FILLED, params: { row: 1, area: 'Skolgården' } });

      rotaRows = [rota()];
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      expect(await refused(batch(row(ANNA), row(BO)))).toMatchObject({ code: SUPERVISION_GAP_FILLED, params: { row: 2 } });
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
    });

    it('writes nothing over the year’s largest number of passes', async () => {
      tx.supervisionShift.count.mockResolvedValue(2000);
      expect(await refused(batch(row(ANNA)))).toMatchObject({ code: 'SUPERVISION_SHIFT_LIMIT' });
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
    });

    it('holds the dates to the year as it stands under the lock', async () => {
      // The year locked ends in the autumn: the row's Från is past it.
      const rows = tx.$queryRaw.getMockImplementation()!;
      tx.$queryRaw.mockImplementation((statement: TemplateStringsArray | { strings: string[] }) =>
        ('strings' in statement ? statement.strings : statement).join('?').includes('FROM "AcademicYears"')
          ? Promise.resolve([{ startDate: YEAR.startDate, endDate: day('2026-12-18') }])
          : rows(statement),
      );
      await expect(batch(row(ANNA))).rejects.toThrow(/ligger utanför läsåret/);
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
    });

    it('refuses a row whose dates are not the gap’s as it stands now', async () => {
      expect(await refused(batch(row(ANNA, { validFrom: null })))).toMatchObject({ code: SUPERVISION_GAP_FILLED });
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
    });

    it('refuses somebody who is not an active teacher of the school', async () => {
      await expect(batch(row(DAN))).rejects.toThrow(/avaktiverad/);
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
    });

    it('counts the rows of one batch against the uppdrag, on whatever weekdays', async () => {
      tx.rast.findMany.mockResolvedValue(
        [1, 2].map((dayOfWeek) => ({ name: 'Förmiddagsrast', minGradeLevel: 0, maxGradeLevel: 6, dayOfWeek, startTime: time('10:00'), endTime: time('10:20') })),
      );
      tx.teacherDuty.findMany.mockResolvedValue([duty(ANNA, { kind: 'RASTVAKT', minutesPerWeek: 30 })]);
      const answer = await refused(batch(row(ANNA), row(ANNA, { dayOfWeek: 2, validFrom: '2027-01-05' })));
      expect(answer).toMatchObject({ code: SUPERVISION_PROPOSAL_STALE, params: { row: 2, reason: 'RAM' } });
      expect(tx.supervisionShift.create).not.toHaveBeenCalled();
    });

    it('lets a walk lead by way of a pass further down the batch', async () => {
      const [SOUTH, MIDDLE, NORTH] = ['site-a', 'site-b', 'site-c'];
      rotaRows = [
        { ...rota(), siteId: NORTH },
        { ...rota(), areaId: HALL, name: 'Hallen', siteId: MIDDLE },
      ];
      tx.rast.findMany.mockResolvedValue(
        [
          ['09:45', '09:55'],
          ['10:00', '10:20'],
        ].map(([start, end]) => ({ name: 'Rast', minGradeLevel: 0, maxGradeLevel: 6, dayOfWeek: 1, startTime: time(start!), endTime: time(end!) })),
      );
      tx.masterLesson.findMany.mockResolvedValue([lesson(ANNA, '09:00', '09:40', { room: { siteId: SOUTH } })]);
      // No figure from the south to the north: only by way of the middle.
      tx.siteTravelTime.findMany.mockResolvedValue([
        { siteAId: SOUTH, siteBId: MIDDLE, minutes: 5 },
        { siteAId: MIDDLE, siteBId: NORTH, minutes: 5 },
      ]);
      const north = row(ANNA);
      const middle = row(ANNA, { areaId: HALL, startTime: '09:45', endTime: '09:55' });
      expect((await refused(batch(north))).params).toMatchObject({ reason: 'TRAVEL' });
      // Somebody else's pass in the middle is no way for her.
      tx.user.findMany.mockResolvedValue([person(ANNA, 'Anna'), person(BO, 'Bo')]);
      expect((await refused(batch(north, { ...middle, userId: BO }))).params).toMatchObject({ row: 1, reason: 'TRAVEL' });
      expect((await batch(north, middle)).shifts).toHaveLength(2);
    });

    it('lets the rows of one batch count against each other', async () => {
      rotaRows = [rota(), { ...rota(), areaId: HALL, name: 'Hallen' }];
      const answer = await refused(batch(row(ANNA), row(ANNA, { areaId: HALL })));
      expect(answer).toMatchObject({ code: SUPERVISION_PROPOSAL_STALE, params: { row: 2, reason: 'PASS' } });
    });
  });

  describe('undoBatch', () => {
    const made = (id: string) => ({ id, ...row(ANNA) });
    const stored = (id: string, rest: Record<string, unknown> = {}) => ({
      id,
      areaId: GARDEN,
      userId: ANNA,
      dayOfWeek: 1,
      startTime: time('10:00'),
      endTime: time('10:20'),
      validFrom: day('2027-01-04'),
      validTo: null,
      note: null,
      ...rest,
    });

    it('removes what stands as it was made, keeps a changed pass and one the vikarietavla decided about, and says which', async () => {
      tx.supervisionShift.findMany.mockResolvedValue([
        stored('same'),
        stored('moved', { startTime: time('10:05') }),
        stored('handed', { userId: BO }),
        stored('noted', { note: 'vid rutschkanan' }),
        stored('ended', { validTo: day('2027-03-01') }),
        stored('covered'),
      ]);
      tx.supervisionCover.findMany.mockResolvedValue([{ shiftId: 'covered' }]);
      tx.supervisionShift.deleteMany.mockResolvedValue({ count: 1 });
      const ids = ['same', 'moved', 'handed', 'noted', 'ended', 'covered', 'gone'];
      expect(await service.undoBatch({ shifts: ids.map(made) }, testUser())).toEqual({
        removed: ['same'],
        kept: [
          { id: 'moved', reason: 'CHANGED' },
          { id: 'handed', reason: 'CHANGED' },
          { id: 'noted', reason: 'CHANGED' },
          { id: 'ended', reason: 'CHANGED' },
          { id: 'covered', reason: 'HAS_COVER' },
        ],
      });
      expect(tx.supervisionShift.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['same'] } } });
    });

    it('says removed only of what is gone', async () => {
      // Row security leaves the second: one of two went.
      tx.supervisionShift.findMany.mockResolvedValueOnce([stored('gone'), stored('stays')]).mockResolvedValueOnce([{ id: 'stays' }]);
      tx.supervisionShift.deleteMany.mockResolvedValue({ count: 1 });
      expect(await service.undoBatch({ shifts: ['gone', 'stays'].map(made) }, testUser())).toEqual({ removed: ['gone'], kept: [] });
    });

    it('deletes nothing when nothing stands as made', async () => {
      tx.supervisionShift.findMany.mockResolvedValue([]);
      expect(await service.undoBatch({ shifts: [made('gone')] }, testUser())).toEqual({ removed: [], kept: [] });
      expect(tx.supervisionShift.deleteMany).not.toHaveBeenCalled();
    });
  });
});
