import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import type { PairRow } from './cover-board';
import { askElsewhere, askRestored, passKey, RESTORED_DATES_MAX, vikarieStandings, type Standing, type VikarieStanding } from './cover-elsewhere';
import type { PassBoardItem } from './supervision-board';

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const [S, T, U] = ['cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'];
const DATE = '2026-10-14';
// 10:00 and 11:00 in Stockholm on that day.
const START = new Date('2026-10-14T08:00:00.000Z');
const END = new Date('2026-10-14T09:00:00.000Z');
const NOW = new Date('2026-10-14T06:00:00.000Z');

/** A row of app.shared_teacher_day as readElsewhere selects it: times in this school's clock. */
const at = (teacher_id: string, from: string, to: string, school = 'Skola h', travel_minutes: number | null = null, date = DATE) => ({
  date,
  teacher_id,
  school,
  start_time: new Date(`1970-01-01T${from}:00.000Z`),
  end_time: new Date(`1970-01-01T${to}:00.000Z`),
  travel_minutes,
});

const row = (over: Partial<PairRow> = {}) =>
  ({ lessonId: 'lesson', date: DATE, startsAt: START, endsAt: END, lessonStatus: 'SCHEDULED', coveringSubstituteIds: [S], ...over }) as PairRow;

const pass = (over: Partial<PassBoardItem> = {}) =>
  ({
    shiftId: 'shift',
    date: DATE,
    startsAt: START.toISOString(),
    endsAt: END.toISOString(),
    substituteId: T,
    status: 'COVERED',
    passed: false,
    runs: true,
    ...over,
  }) as PassBoardItem;

const standing = (teacherId: string, over: Partial<VikarieStanding> = {}): VikarieStanding => ({ on: 'lesson', teacherId, date: DATE, startsAt: START, endsAt: END, ...over });

describe('the vikaries the other school is asked about', () => {
  it('takes every covering substitute of a lesson that goes ahead and has not ended, once however many absent teachers the lesson has', () => {
    const found = vikarieStandings([row({ coveringSubstituteIds: [S, U] }), row({ coveringSubstituteIds: [S, U] })], [], NOW);
    expect(found).toEqual([standing(S), standing(U)]);
  });

  it('leaves a cancelled lesson, one that has ended and one without a vikarie', () => {
    const rows = [row({ lessonStatus: 'CANCELLED' }), row({ lessonId: 'ended', endsAt: NOW }), row({ lessonId: 'open', coveringSubstituteIds: [] }), row({ lessonId: 'none', coveringSubstituteIds: null })];
    expect(vikarieStandings(rows, [], NOW)).toEqual([]);
  });

  it('takes a pass that is covered and runs, and no other', () => {
    const passes = [
      pass(),
      pass({ shiftId: 'stale', status: 'OPEN' }),
      pass({ shiftId: 'past', passed: true }),
      pass({ shiftId: 'off', runs: false }),
      pass({ shiftId: 'nobody', substituteId: null }),
    ];
    expect(vikarieStandings([], passes, NOW)).toEqual([standing(T, { on: passKey('shift', DATE) })]);
  });
});

describe('who is at another school then', () => {
  let tx: TxMock;
  beforeEach(() => {
    tx = createTxMock();
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
  });
  const ask = (standings: VikarieStanding[]) => askElsewhere(tx as unknown as PrismaClient, standings, 'Europe/Stockholm');

  it('names the school for the vikarie whose time it meets, by the board row, in one statement however many dates', async () => {
    tx.$queryRaw.mockResolvedValue([at(S, '10:30', '11:30'), at(U, '11:00', '12:00'), at(T, '09:00', '10:00', 'Skola i', null, '2026-10-15')]);
    const found = await ask([standing(S), standing(U), standing(T, { on: 'other', date: '2026-10-15', startsAt: new Date('2026-10-15T07:30:00.000Z'), endsAt: new Date('2026-10-15T08:30:00.000Z') })]);
    // U's time there begins as the lesson ends.
    expect([...found]).toEqual([
      ['lesson', [{ teacherId: S, schools: 'Skola h' }]],
      ['other', [{ teacherId: T, schools: 'Skola i' }]],
    ]);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('counts the walk between the schools, and names two schools once each in one text', async () => {
    tx.$queryRaw.mockResolvedValue([at(S, '11:10', '12:00', 'Skola ö', 15), at(S, '09:00', '10:30', 'Skola h'), at(S, '10:30', '11:00', 'Skola h')]);
    expect((await ask([standing(S)])).get('lesson')).toEqual([{ teacherId: S, schools: 'Skola h, Skola ö' }]);
    tx.$queryRaw.mockResolvedValue([at(S, '11:10', '12:00', 'Skola ö')]);
    expect((await ask([standing(S)])).size).toBe(0);
  });

  it('names both vikaries of one board row who are elsewhere', async () => {
    tx.$queryRaw.mockResolvedValue([at(S, '10:30', '11:30'), at(U, '10:00', '11:00', 'Skola i')]);
    expect((await ask([standing(S), standing(U)])).get('lesson')).toEqual([
      { teacherId: S, schools: 'Skola h' },
      { teacherId: U, schools: 'Skola i' },
    ]);
  });

  describe('after an undo', () => {
    const restored = (teacherId: string, date = DATE): Standing => ({ teacherId, date, startsAt: new Date(`${date}T08:00:00.000Z`), endsAt: new Date(`${date}T09:00:00.000Z`) });
    const askBack = (standings: Standing[], now = NOW) => askRestored(tx as unknown as PrismaClient, SCHOOL, standings, now);

    it('asks nothing of the other school when nobody put back is marked as shared', async () => {
      tx.sharedTeacherMark.findMany.mockResolvedValue([]);
      expect(await askBack([restored(S), restored(S, '2026-10-15')])).toEqual({});
      expect(tx.sharedTeacherMark.findMany).toHaveBeenCalledWith({ where: { schoolId: SCHOOL, teacherId: { in: [S] } }, select: { teacherId: true } });
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    });

    it('asks only for the marked teacher’s days, and says the schools and at how many times', async () => {
      tx.sharedTeacherMark.findMany.mockResolvedValue([{ teacherId: S }]);
      tx.$queryRaw.mockResolvedValue([at(S, '10:00', '11:00'), at(S, '10:00', '11:00', 'Skola i', null, '2026-10-16'), at(T, '10:00', '11:00', 'Skola t', null, '2026-10-15')]);
      const answer = await askBack([restored(S), restored(S, '2026-10-16'), restored(T, '2026-10-15'), restored(S, '2026-10-19')]);
      expect(answer).toEqual({ restoredElsewhere: { schools: 'Skola h, Skola i', times: 2, first: '2026-10-14T08:00:00.000Z', timezone: 'Europe/Stockholm' } });
      expect((tx.$queryRaw.mock.calls[0]![0] as { values: unknown[] }).values).toEqual([[DATE, '2026-10-16', '2026-10-19']]);
    });

    it('asks about the nearest dates of a long absence only, in whatever order they were put back, and says that it did not ask about all', async () => {
      tx.sharedTeacherMark.findMany.mockResolvedValue([{ teacherId: S }]);
      const days = Array.from({ length: RESTORED_DATES_MAX + 1 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10));
      expect(await askBack([...days].reverse().map((day) => restored(S, day)))).toEqual({ elsewhereUnchecked: true });
      expect((tx.$queryRaw.mock.calls[0]![0] as { values: unknown[] }).values).toEqual([days.slice(0, RESTORED_DATES_MAX)]);
      expect(await askBack(days.slice(0, RESTORED_DATES_MAX).map((day) => restored(S, day)))).toEqual({});
    });

    it('an absence ended backwards: times that have ended are not asked about, do not fill the limit, and the first one said is one still ahead', async () => {
      tx.sharedTeacherMark.findMany.mockResolvedValue([{ teacherId: S }]);
      const day = (i: number) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10);
      const passed = Array.from({ length: RESTORED_DATES_MAX + 10 }, (_, i) => restored(S, day(i)));
      const ahead = [restored(S, '2027-04-01'), restored(S, '2027-04-02')];
      tx.$queryRaw.mockResolvedValue([at(S, '10:00', '11:00', 'Skola h', null, '2027-04-02'), at(S, '10:00', '11:00', 'Skola h', null, day(0))]);
      expect(await askBack([...passed, ...ahead], new Date('2027-03-31T12:00:00.000Z'))).toEqual({
        restoredElsewhere: { schools: 'Skola h', times: 1, first: '2027-04-02T08:00:00.000Z', timezone: 'Europe/Stockholm' },
      });
      expect((tx.$queryRaw.mock.calls[0]![0] as { values: unknown[] }).values).toEqual([['2027-04-01', '2027-04-02']]);
    });

    it('counts times, not teachers: two put back onto one time are one', async () => {
      tx.sharedTeacherMark.findMany.mockResolvedValue([{ teacherId: S }, { teacherId: U }]);
      tx.$queryRaw.mockResolvedValue([at(S, '10:00', '11:00'), at(U, '10:00', '11:00')]);
      expect(await askBack([restored(S), restored(U)])).toMatchObject({ restoredElsewhere: { times: 1 } });
    });

    it('asks nothing at all when everything put back has ended, and counts a lesson under way', async () => {
      tx.sharedTeacherMark.findMany.mockResolvedValue([{ teacherId: S }]);
      expect(await askBack([restored(S)], new Date('2026-10-14T09:00:00.000Z'))).toEqual({});
      expect(tx.sharedTeacherMark.findMany).not.toHaveBeenCalled();
      tx.$queryRaw.mockResolvedValue([at(S, '10:00', '11:00')]);
      expect(await askBack([restored(S)], new Date('2026-10-14T08:30:00.000Z'))).toMatchObject({ restoredElsewhere: { times: 1 } });
    });
  });
});
