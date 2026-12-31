import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import type { PersonDay, PersonLesson } from '../cover/cover-rules';
import { readTeacherDays } from '../exams/exam-reads';
import type { GroupFacts } from '../publication/activity-plan';
import { loadGroupFacts, memberHomes } from '../publication/activity-replacements';
import { markedIds } from '../users/person-protections';
import {
  busyToTakeBack,
  coverClashDate,
  dayWithMoves,
  dutyPrint,
  examState,
  passesMeet,
  readExamFacts,
  restCount,
  shiftPrint,
  unavailableAmong,
  wall,
  type RunMoves,
} from './teacher-handover.rest';

jest.mock('../users/person-protections', () => ({ markedIds: jest.fn() }));
jest.mock('../exams/exam-reads', () => ({ readTeacherDays: jest.fn() }));
jest.mock('../publication/activity-replacements', () => ({ loadGroupFacts: jest.fn(), memberHomes: jest.fn() }));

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
    ['goes without a sitting when the window begins on the date', { date: null, windowFrom: '2027-03-01' }, { status: 'GOES', blocked: null }],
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
    ['one that starts as the other ends', { startTime: time('11:45'), endTime: time('12:00') }],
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

const personDay = (over: Partial<PersonDay> = {}): PersonDay => ({
  userId: 'to',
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
  ...over,
});

const span = (from: string, to: string) => ({ start: instant(from).getTime(), end: instant(to).getTime() });

const lesson = (id: string, date: string, from: string, to: string, over: Partial<PersonLesson> = {}): PersonLesson => ({
  id,
  date,
  ...span(`${date}T${from}`, `${date}T${to}`),
  status: 'SCHEDULED',
  cancelCause: null,
  studentGroupId: '8B',
  subjectId: 'no',
  roomId: null,
  ...over,
});

const moves = (over: Partial<RunMoves> = {}): RunMoves => ({ lessons: [], duties: [], passes: [], ...over });

describe('the successor’s day with what the run gives them', () => {
  // 9 March 2027 is a Tuesday; the school is an hour ahead of UTC.
  const DATE = '2027-03-09';
  const duty = (validFrom: string | null, validTo: string | null, dayOfWeek = 2) => ({ label: 'Mentorstid', validFrom, validTo, times: [{ dayOfWeek, startTime: time('10:00'), endTime: time('11:00') }] });
  const pass = (validFrom: string | null, validTo: string | null, dayOfWeek = 2) => ({ dayOfWeek, startTime: time('12:00'), endTime: time('12:20'), validFrom, validTo });

  it('lays on the lessons of the date, the uppdrag’s times and the passes that run then', () => {
    const laid = dayWithMoves(
      personDay(),
      DATE,
      moves({ lessons: [lesson('a', DATE, '09:00', '10:00'), lesson('b', '2027-03-10', '09:00', '10:00')], duties: [duty(DATE, null)], passes: [pass(null, DATE)] }),
      ZONE,
    );
    expect(laid.lessons.map((row) => row.id)).toEqual(['a']);
    expect(laid.closures).toEqual([{ span: span('2027-03-09T09:00', '2027-03-09T10:00'), kind: 'DUTY', label: 'Mentorstid' }]);
    expect(laid.supervision).toEqual([expect.objectContaining({ date: DATE, ...span('2027-03-09T11:00', '2027-03-09T11:20') })]);
  });

  it.each<[string, Partial<RunMoves>]>([
    ['an uppdrag that begins after the date', { duties: [duty('2027-03-10', null)] }],
    ['one that ended before it', { duties: [duty(null, '2027-03-08')] }],
    ['one of another weekday', { duties: [duty(null, null, 3)] }],
    ['a pass that begins after the date', { passes: [pass('2027-03-16', null)] }],
    ['a pass of another weekday', { passes: [pass(null, null, 3)] }],
  ])('leaves %s off', (_name, over) => {
    const laid = dayWithMoves(personDay(), DATE, moves(over), ZONE);
    expect([...laid.closures, ...(laid.supervision ?? [])]).toEqual([]);
  });

  it('leaves the day as it was read when nothing is given', () => {
    const read = personDay();
    expect(dayWithMoves(read, DATE, undefined, ZONE)).toBe(read);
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
  /** Every exam here is for 9A: asked for by name of the exam, only once a sitting of it is to be judged. */
  const txOfExams = (): TxMock => {
    const tx = createTxMock();
    tx['examGroup']!['findMany']!.mockImplementation(async (query: { where: { examId: { in: string[] } } }) => query.where.examId.in.map((examId) => ({ examId, studentGroupId: '9A' })));
    return tx;
  };
  const read = (tx: TxMock, over: Parameters<typeof readExamFacts>[1] = args()) => readExamFacts(tx as unknown as PrismaClient, over);
  // A sitting of 9 March, a Tuesday: 09:00 to 10:00 UTC, 10:00 to 11:00 in Stockholm.
  const sitting = (dayOfMarch: string, id: string) => ({ id, startsAt: instant(`2027-03-${dayOfMarch}T09:00`), endsAt: instant(`2027-03-${dayOfMarch}T10:00`) });
  const group = (id: string): GroupFacts => ({ id, name: id, kind: 'CLASS', gradeLevel: 9, halfOfId: null });
  /** The successor's days as the reader answers them, by date; a date not named is a free one. */
  const successorDays = (byDate: Record<string, Partial<PersonDay>>) =>
    jest.mocked(readTeacherDays).mockImplementation(async (_tx, _school, _ids, dates) => new Map(dates.map((date) => [date, new Map([[TO, personDay(byDate[date])]])])));
  const oneExam = (byDate: Record<string, Partial<PersonDay>>): TxMock => {
    successorDays(byDate);
    const tx = txOfExams();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([row(FROM, 'e1', 'b1')]);
    tx['roomBooking']!['findMany']!.mockResolvedValue([sitting('09', 'b1')]);
    tx['calendarLesson']!['findMany']!.mockImplementation(async (query: { where: { id: { in: string[] } } }) => query.where.id.in.map((id) => ({ id, subject: { name: 'NO' }, studentGroup: { name: '8B' } })));
    return tx;
  };

  beforeEach(() => {
    jest.mocked(markedIds).mockResolvedValue(new Set());
    jest.mocked(loadGroupFacts).mockResolvedValue([group('9A'), group('8B')]);
    jest.mocked(memberHomes).mockResolvedValue(new Map());
    jest.mocked(readTeacherDays).mockReset();
  });

  it('says nothing of a school where the leaving teacher watches none', async () => {
    const tx = txOfExams();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([row(TO, 'e1', null)]);
    await expect(read(tx)).resolves.toEqual([]);
    expect(tx['roomBooking']!['findMany']).not.toHaveBeenCalled();
    expect(readTeacherDays).not.toHaveBeenCalled();
  });

  it('judges each by its booked sitting, the successor’s own vakt and day, and leaves out a dead activity', async () => {
    successorDays({ '2027-03-11': { lessons: [lesson('l1', '2027-03-11', '09:30', '10:30')] } });
    const tx = txOfExams();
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
    tx['roomBooking']!['findMany']!.mockResolvedValue([sitting('09', 'b1'), sitting('10', 'b2'), sitting('11', 'b3'), sitting('08', 'b4'), sitting('12', 'b5'), sitting('12', 'b6')]);
    tx['calendarLesson']!['findMany']!.mockResolvedValue([{ id: 'l1', subject: { name: 'NO' }, studentGroup: { name: '8B' } }]);

    const facts = Object.fromEntries((await read(tx)).map((fact) => [fact.examId, fact]));
    expect(facts['goes']).toMatchObject({ status: 'GOES', blocked: null, date: '2027-03-09', roomId: 'room-goes', conflicts: [] });
    expect(facts['vakt']).toMatchObject({ status: 'LEFT', blocked: 'SUCCESSOR_BUSY' });
    expect(facts['vakt']!.conflicts).toEqual([expect.objectContaining({ kind: 'EXAM', label: 'other', startTime: '10:00' })]);
    expect(facts['lesson']!.conflicts).toEqual([{ kind: 'LESSON', subjectName: 'NO', groupName: '8B', dayOfWeek: 4, startDate: '2027-03-11', startTime: '10:30', endTime: '11:30' }]);
    expect(facts['already']).toMatchObject({ status: 'LEFT', blocked: 'SUCCESSOR_ALREADY', successorAlready: true, conflicts: [] });
    expect(facts['dead']).toMatchObject({ status: 'ENDED', blocked: null });
    expect(facts['reversed']).toMatchObject({ status: 'ENDED', blocked: null });
    expect(facts['unbooked']).toMatchObject({ status: 'GOES', date: null });
  });

  // PostgreSQL answers in any order; the exams are said by their date, one not booked by its window's start, then by name, and what is in the way by the hour.
  it('says the exams and what is in the way in their own order, whatever order the database answers in', async () => {
    successorDays({ '2027-03-09': { lessons: [lesson('late', '2027-03-09', '09:45', '10:45'), lesson('early', '2027-03-09', '08:30', '09:15')] } });
    const tx = txOfExams();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([
      row(FROM, 'Senare', null, { windowFrom: day('2027-03-10') }),
      row(FROM, 'Prov 10', 'b1'),
      row(FROM, 'Prov 9', 'b2'),
      row(FROM, 'Först', null, { windowFrom: day('2027-03-01') }),
    ]);
    tx['roomBooking']!['findMany']!.mockResolvedValue([sitting('09', 'b1'), sitting('09', 'b2')]);
    tx['calendarLesson']!['findMany']!.mockImplementation(async (query: { where: { id: { in: string[] } } }) => query.where.id.in.map((id) => ({ id, subject: { name: id }, studentGroup: { name: '8B' } })));
    const facts = await read(tx);
    expect(facts.map((fact) => fact.name)).toEqual(['Först', 'Prov 9', 'Prov 10', 'Senare']);
    expect(facts[1]!.conflicts.map((conflict) => conflict.subjectName)).toEqual(['early', 'late']);
  });

  it('says a protected identity only as cannot be a tentamensvakt', async () => {
    jest.mocked(markedIds).mockResolvedValue(new Set([TO]));
    const tx = txOfExams();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([row(FROM, 'e1', null)]);
    await expect(read(tx)).resolves.toEqual([expect.objectContaining({ status: 'LEFT', blocked: 'SUCCESSOR_CANNOT', conflicts: [] })]);
  });

  const AT = span('2027-03-09T09:00', '2027-03-09T10:00');
  const TUESDAY = { dayOfWeek: 2, startDate: '2027-03-09', startTime: '10:00', endTime: '11:00' };

  // The exam page asks teacherFreeFor of the same read: each of these it refuses.
  it.each<[string, Partial<PersonDay>, Record<string, unknown>]>([
    ['an absence', { absences: [AT] }, { kind: 'ABSENT' }],
    ['a pass of their own', { supervision: [{ id: 'p', date: '2027-03-09', ...AT }] }, { kind: 'SUPERVISION' }],
    ['a fixed time of their own uppdrag', { closures: [{ span: AT, kind: 'DUTY', label: 'Ämnesråd' }] }, { kind: 'DUTY', label: 'Ämnesråd' }],
    ['a closed time', { closures: [{ span: AT, kind: 'UNAVAILABLE', label: null }] }, { kind: 'UNAVAILABLE' }],
    ['a booking', { bookings: [AT] }, { kind: 'BOOKED' }],
    ['a pool member not declared free', { pool: { member: true, hasEmployment: false, windows: [] } }, { kind: 'NOT_DECLARED' }],
  ])('is busy with %s, and says it', async (_name, over, conflict) => {
    const [fact] = await read(oneExam({ '2027-03-09': over }));
    expect(fact).toMatchObject({ status: 'LEFT', blocked: 'SUCCESSOR_BUSY' });
    expect(fact!.conflicts).toEqual([{ ...TUESDAY, ...conflict }]);
  });

  it('says a whole day away without a clock', async () => {
    const [fact] = await read(oneExam({ '2027-03-09': { absences: [span('2027-03-08T23:00', '2027-03-09T23:00')] } }));
    expect(fact!.conflicts).toEqual([{ kind: 'ABSENT', dayOfWeek: 2, startDate: '2027-03-09' }]);
  });

  it('is not busy with a lesson of a group the exam takes, a cancelled one or what only touches', async () => {
    const [fact] = await read(
      oneExam({
        '2027-03-09': {
          lessons: [lesson('own', '2027-03-09', '09:00', '10:00', { studentGroupId: '9A' }), lesson('off', '2027-03-09', '09:00', '10:00', { status: 'CANCELLED' }), lesson('after', '2027-03-09', '10:00', '11:00')],
          absences: [span('2027-03-09T07:00', '2027-03-09T09:00')],
        },
      }),
    );
    expect(fact).toMatchObject({ status: 'GOES', blocked: null, conflicts: [] });
  });

  it('asks of what the run gives them as well, when Pröva says what that is', async () => {
    const given = moves({ lessons: [lesson('moved', '2027-03-09', '09:00', '10:00')], duties: [{ label: 'Mentorstid', validFrom: null, validTo: null, times: [{ dayOfWeek: 2, startTime: time('10:00'), endTime: time('11:00') }] }] });
    const [before] = await read(oneExam({}));
    expect(before).toMatchObject({ status: 'GOES' });
    const [after] = await read(oneExam({}), { ...args(), moves: async () => given });
    expect(after).toMatchObject({ status: 'LEFT', blocked: 'SUCCESSOR_BUSY' });
    expect(after!.conflicts.map((conflict) => conflict.kind)).toEqual(['LESSON', 'DUTY']);
  });

  // What *Ångra allt* asks: the sittings named are the holder's to give back, and every other sitting of the taker's is in the way at its time.
  it('asks of the sittings named, and of no other the holder watches', async () => {
    successorDays({});
    const tx = txOfExams();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([row('holder', 'e1', 'b1'), row('holder', 'e9', 'b9'), row(TO, 'e2', 'b2')]);
    tx['roomBooking']!['findMany']!.mockImplementation(async (query: { where: { id: { in: string[] } } }) => [sitting('09', 'b1'), sitting('09', 'b2'), sitting('11', 'b9')].filter((booking) => query.where.id.in.includes(booking.id)));
    const busy = await busyToTakeBack(tx as unknown as PrismaClient, { ...args(), holderId: 'holder', toId: TO, examIds: ['e1'] });
    expect([...busy.keys()]).toEqual(['e1']);
    expect(busy.get('e1')).toEqual([expect.objectContaining({ kind: 'EXAM', label: 'e2' })]);
  });

  it('asks what the run gives only where there is a booked sitting to judge', async () => {
    const asked = jest.fn(async () => moves());
    const tx = oneExam({});
    tx['examInvigilator']!['findMany']!.mockResolvedValue([row(FROM, 'e1', null)]);
    await read(tx, { ...args(), moves: asked });
    expect(asked).not.toHaveBeenCalled();
    await read(oneExam({}), { ...args(), moves: asked });
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('reads the successor’s days once for all the sittings from the date', async () => {
    const tx = oneExam({});
    tx['examInvigilator']!['findMany']!.mockResolvedValue([row(FROM, 'e1', 'b1'), row(FROM, 'e2', 'b2'), row(FROM, 'e3', 'b3')]);
    tx['roomBooking']!['findMany']!.mockResolvedValue([sitting('11', 'b1'), sitting('09', 'b2'), sitting('09', 'b3')]);
    await read(tx);
    expect(readTeacherDays).toHaveBeenCalledTimes(1);
    expect(readTeacherDays).toHaveBeenCalledWith(tx, 's', [TO], ['2027-03-09', '2027-03-11'], ZONE, 'y');
  });
});
