import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { markedIds } from '../users/person-protections';
import {
  coverClashDate,
  dutyPrint,
  examState,
  passesMeet,
  readExamFacts,
  restCount,
  shiftPrint,
  unavailableAmong,
  wall,
} from './teacher-handover.rest';

jest.mock('../users/person-protections', () => ({ markedIds: jest.fn() }));

const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);
const instant = (value: string): Date => new Date(`${value}:00.000Z`);
const ZONE = 'Europe/Stockholm';

describe('what the last step is given', () => {
  it('counts every thing of the four kinds, and none when there is no rest', () => {
    expect(restCount({ duties: ['a'], shifts: ['b', 'c'], classes: [], exams: ['d'] })).toBe(4);
    expect(restCount(undefined)).toBe(0);
  });
});

describe('a tentamensvakt', () => {
  const exam = { date: '2027-03-10', windowFrom: '2027-03-08', fromDate: '2027-03-01', successorAlready: false, successorCannot: false, busy: false };

  it.each<[string, Record<string, unknown>, { status: string; blocked: string | null }]>([
    ['goes when its sitting is after the date', {}, { status: 'GOES', blocked: null }],
    ['goes when its sitting is on the date', { date: '2027-03-01' }, { status: 'GOES', blocked: null }],
    ['is over when its sitting is before the date', { date: '2027-02-28' }, { status: 'ENDED', blocked: null }],
    ['goes without a sitting when the whole window is on the date or later', { date: null }, { status: 'GOES', blocked: null }],
    ['stays without a sitting when the planner may still lay it before the date', { date: null, windowFrom: '2027-02-22' }, { status: 'LEFT', blocked: 'NOT_BOOKED' }],
    ['stays when the successor already watches it', { successorAlready: true }, { status: 'LEFT', blocked: 'SUCCESSOR_ALREADY' }],
    ['stays when the successor may not be a tentamensvakt', { successorCannot: true }, { status: 'LEFT', blocked: 'SUCCESSOR_CANNOT' }],
    ['stays when the successor is busy then', { busy: true }, { status: 'LEFT', blocked: 'SUCCESSOR_BUSY' }],
  ])('%s', (_name, over, expected) => {
    expect(examState({ ...exam, ...over } as typeof exam)).toEqual(expected);
  });
});

describe('a row as the handover left it', () => {
  const slot = (dayOfWeek: number, from: string) => ({ availabilityConstraint: { dayOfWeek, startTime: time(from), endTime: time('17:00') } });
  const duty = {
    kind: 'MENTORSKAP',
    label: 'Mentor',
    minutesPerWeek: 60,
    countsAsTeaching: true,
    subjectId: null,
    studentGroupId: 'g',
    note: null,
    validFrom: day('2027-01-11'),
    validTo: null,
    slots: [slot(1, '15:30'), slot(4, '15:30')],
  };
  const shift = { areaId: 'a', dayOfWeek: 2, startTime: time('10:00'), endTime: time('10:15'), validFrom: null, validTo: null, note: null };

  it('is the same whatever order its times were read in', () => {
    expect(dutyPrint({ ...duty, slots: [slot(4, '15:30'), slot(1, '15:30')] })).toBe(dutyPrint(duty));
  });

  it.each<[string, Partial<typeof duty>]>([
    ['its name', { label: 'Mentor 7B' }],
    ['its end', { validTo: day('2027-06-01') as never }],
    ['a note', { note: 'ändrad' as never }],
    ['a time of it', { slots: [slot(1, '15:30'), slot(4, '16:00')] }],
  ])('is another once somebody has changed %s', (_name, over) => {
    expect(dutyPrint({ ...duty, ...over })).not.toBe(dutyPrint(duty));
  });

  it('is another pass once its time or dates are changed', () => {
    expect(shiftPrint({ ...shift, startTime: time('10:05') })).not.toBe(shiftPrint(shift));
    expect(shiftPrint({ ...shift, validTo: day('2027-06-01') as never })).not.toBe(shiftPrint(shift));
    expect(shiftPrint({ ...shift })).toBe(shiftPrint(shift));
  });
});

describe('the successor’s passes on the vikarietavla', () => {
  const pass = { dayOfWeek: 1, startTime: time('12:00'), endTime: time('12:15') };
  // Monday 2027-02-01 in Stockholm is one hour ahead of UTC.
  const held = [{ date: day('2027-02-01'), startsAt: instant('2027-02-01T11:05'), endsAt: instant('2027-02-01T11:20') }];

  it('is a clash on a date of the pass’s own, at its time', () => {
    expect(coverClashDate(pass, '2027-01-11', '2027-06-11', held, ZONE)).toBe('2027-02-01');
  });

  it.each<[string, Partial<typeof pass>, string, string]>([
    ['another weekday', { dayOfWeek: 2 }, '2027-01-11', '2027-06-11'],
    ['another time', { startTime: time('13:00'), endTime: time('13:15') }, '2027-01-11', '2027-06-11'],
    ['before the pass changes hands', {}, '2027-02-08', '2027-06-11'],
    ['after the pass has ended', {}, '2027-01-11', '2027-01-25'],
  ])('is none on %s', (_name, over, from, to) => {
    expect(coverClashDate({ ...pass, ...over }, from, to, held, ZONE)).toBeNull();
  });
});

describe('two passes of one teacher', () => {
  const mine = { dayOfWeek: 1, startTime: time('12:00'), endTime: time('12:15'), from: '2027-01-11', to: '2027-03-01' };
  const other = { dayOfWeek: 1, startTime: time('12:10'), endTime: time('12:25'), validFrom: null, validTo: null };

  it('meet in weekday, clock and dates', () => {
    expect(passesMeet(mine, other)).toBe(true);
  });

  it.each<[string, Partial<typeof other>]>([
    ['another weekday', { dayOfWeek: 3 }],
    ['one that ends as the other starts', { startTime: time('12:15'), endTime: time('12:30') }],
    ['one that begins after it has ended', { validFrom: day('2027-04-05') as never }],
  ])('do not on %s', (_name, over) => {
    expect(passesMeet(mine, { ...other, ...over })).toBe(false);
  });
});

describe('the successor’s weekly unavailability', () => {
  const rows = [
    { dayOfWeek: 2, startTime: time('08:00'), endTime: time('09:00') },
    { dayOfWeek: 3, startTime: time('08:00'), endTime: time('09:00') },
  ];

  it('says which of them a time meets', () => {
    expect(unavailableAmong(rows)(2, { startTime: time('08:30'), endTime: time('10:00') })).toEqual([{ kind: 'UNAVAILABLE', dayOfWeek: 2, startTime: '08:00', endTime: '09:00' }]);
    expect(unavailableAmong(rows)(2, { startTime: time('09:00'), endTime: time('10:00') })).toEqual([]);
  });

  it('reads a clock in the school’s own zone', () => {
    expect(wall(instant('2027-02-01T11:05'), ZONE).clock).toBe('12:05');
    expect(wall(instant('2027-07-01T10:05'), ZONE).clock).toBe('12:05');
  });
});

describe('the exams the leaving teacher watches', () => {
  const FROM = 'from';
  const TO = 'to';
  const args = () => ({
    schoolId: 's',
    academicYearId: 'y',
    fromId: FROM,
    toId: TO,
    fromDate: '2027-03-01',
    timezone: ZONE,
  });
  const row = (teacherId: string, examId: string, bookingId: string | null, over: Record<string, unknown> = {}) => ({
    teacherId,
    examId,
    roomId: `room-${examId}`,
    sitting: { bookingId, exam: { name: examId, windowFrom: day('2027-03-08'), windowTo: day('2027-03-12'), activity: { removedAt: null, batch: { reversedAt: null } }, ...over } },
  });
  const read = (tx: TxMock, over = args()) => readExamFacts(tx as unknown as PrismaClient, over);

  beforeEach(() => jest.mocked(markedIds).mockResolvedValue(new Set()));

  it('says nothing of a school where the leaving teacher watches none', async () => {
    const tx = createTxMock();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([row(TO, 'e1', null)]);
    await expect(read(tx)).resolves.toEqual([]);
    expect(tx['roomBooking']!['findMany']).not.toHaveBeenCalled();
  });

  it('judges each by its booked sitting, the successor’s own vakt, lesson and week, and leaves out a dead activity', async () => {
    const tx = createTxMock();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([
      row(FROM, 'goes', 'b1'),
      row(FROM, 'vakt', 'b2'),
      row(TO, 'other', 'b2'),
      row(FROM, 'lesson', 'b3'),
      row(FROM, 'already', 'b4'),
      row(TO, 'already', 'b4'),
      row(FROM, 'dead', 'b5', { activity: { removedAt: new Date(), batch: { reversedAt: null } } }),
      row(FROM, 'reversed', 'b6', { activity: { removedAt: null, batch: { reversedAt: new Date() } } }),
      row(FROM, 'unbooked', null, { activity: null }),
    ]);
    const at = (dayOfMarch: string, id: string) => ({ id, startsAt: instant(`2027-03-${dayOfMarch}T09:00`), endsAt: instant(`2027-03-${dayOfMarch}T10:00`) });
    tx['roomBooking']!['findMany']!.mockResolvedValue([at('09', 'b1'), at('10', 'b2'), at('11', 'b3'), at('08', 'b4'), at('12', 'b5'), at('12', 'b6')]);
    tx['calendarLesson']!['findMany']!.mockResolvedValue([{ startsAt: instant('2027-03-11T09:30'), endsAt: instant('2027-03-11T10:30'), subject: { name: 'NO' }, studentGroup: { name: '8B' } }]);

    const facts = Object.fromEntries((await read(tx)).map((fact) => [fact.examId, fact]));
    expect(facts['goes']).toMatchObject({ status: 'GOES', blocked: null, date: '2027-03-09', roomId: 'room-goes', conflicts: [] });
    expect(facts['vakt']).toMatchObject({ status: 'LEFT', blocked: 'SUCCESSOR_BUSY' });
    expect(facts['vakt']!.conflicts).toEqual([expect.objectContaining({ kind: 'EXAM', label: 'other', startTime: '10:00' })]);
    expect(facts['lesson']!.conflicts).toEqual([expect.objectContaining({ kind: 'LESSON', subjectName: 'NO', groupName: '8B', startTime: '10:30' })]);
    expect(facts['already']).toMatchObject({ status: 'LEFT', blocked: 'SUCCESSOR_ALREADY', successorAlready: true, conflicts: [] });
    expect(facts['dead']).toMatchObject({ status: 'ENDED', blocked: null });
    expect(facts['reversed']).toMatchObject({ status: 'ENDED', blocked: null });
    expect(facts['unbooked']).toMatchObject({ status: 'GOES', date: null });
  });

  it('says a protected identity only as cannot be a tentamensvakt', async () => {
    jest.mocked(markedIds).mockResolvedValue(new Set([TO]));
    const tx = createTxMock();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([row(FROM, 'e1', null)]);
    await expect(read(tx)).resolves.toEqual([expect.objectContaining({ status: 'LEFT', blocked: 'SUCCESSOR_CANNOT', conflicts: [] })]);
  });

  it('counts the successor’s weekly unavailability at the booked time', async () => {
    const tx = createTxMock();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([row(FROM, 'e1', 'b1')]);
    tx['roomBooking']!['findMany']!.mockResolvedValue([{ id: 'b1', startsAt: instant('2027-03-09T09:00'), endsAt: instant('2027-03-09T10:00') }]);
    // 9 March 2027 is a Tuesday, and the sitting is 10:00 to 11:00 in Stockholm.
    tx['availabilityConstraint']!['findMany']!.mockResolvedValue([{ dayOfWeek: 2, startTime: time('10:30'), endTime: time('12:00') }]);
    const facts = await read(tx);
    expect(tx['availabilityConstraint']!['findMany']).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: TO, type: 'UNAVAILABLE', date: null }) }));
    expect(facts[0]).toMatchObject({ status: 'LEFT', blocked: 'SUCCESSOR_BUSY', conflicts: [{ kind: 'UNAVAILABLE', dayOfWeek: 2, startTime: '10:30', endTime: '12:00', startDate: '2027-03-09' }] });
  });
});
