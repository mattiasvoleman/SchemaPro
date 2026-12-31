import type { PrismaClient } from '@prisma/client';
import { Role } from '../auth/enums/role.enum';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { schoolTimezone } from '../cover/cover-context';
import { lockTeachers } from '../cover/cover-decisions';
import { tellNewMentors } from '../family/leave-notices';
import { syncReplacementsInTransaction } from '../publication/activity-replacements';
import { lockStaffRow } from '../staffing/staff-lock';
import { lockSchedule, lockShiftsForUpdate } from '../supervision/supervision.service';
import { markedIds } from '../users/person-protections';
import { busyToTakeBack, dutyPrint, shiftPrint } from './teacher-handover.rest';
import { undoRest, writeRest } from './teacher-handover.rest-write';
import type { HandoverRun, ItemWrite } from './teacher-handover.run';
import type { StepDeps } from './teacher-handover.step';

jest.mock('../cover/cover-context', () => ({ ...jest.requireActual('../cover/cover-context'), schoolTimezone: jest.fn() }));
jest.mock('../cover/cover-decisions', () => ({ ...jest.requireActual('../cover/cover-decisions'), lockTeachers: jest.fn() }));
jest.mock('../family/leave-notices', () => ({ tellNewMentors: jest.fn() }));
jest.mock('../publication/activity-replacements', () => ({ syncReplacementsInTransaction: jest.fn() }));
jest.mock('../staffing/staff-lock', () => ({ lockStaffRow: jest.fn() }));
jest.mock('../supervision/supervision.service', () => ({ lockSchedule: jest.fn(), lockShiftsForUpdate: jest.fn() }));
jest.mock('../users/person-protections', () => ({ markedIds: jest.fn() }));
jest.mock('./teacher-handover.rest', () => ({ ...jest.requireActual('./teacher-handover.rest'), busyToTakeBack: jest.fn() }));

const FROM = 'from';
const TO = 'to';
const ADMIN = 'admin';
const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);

// A date long after today: a klasslärare is not taken off.
const AHEAD = '2096-09-03'; // a Monday
const NOTIFY = { notifications: {} } as unknown as StepDeps;

const run = (rest: Partial<{ duties: string[]; shifts: string[]; classes: string[]; exams: string[] }>, over: Partial<HandoverRun> = {}): HandoverRun =>
  ({
    runId: 'run',
    attempt: 1,
    schoolId: 'school',
    academicYearId: 'year',
    fromId: FROM,
    toId: TO,
    fromDate: AHEAD,
    user: { userId: ADMIN, adminProfile: 'FULL', role: 'SCHOOL_ADMIN' },
    selection: { groups: [], hand: false, rest: { duties: [], shifts: [], classes: [], exams: [], ...rest } },
    ...over,
  }) as unknown as HandoverRun;

function txWith(): TxMock {
  const tx = createTxMock();
  tx['academicYear']!['findUniqueOrThrow']!.mockResolvedValue({ startDate: day('2096-08-13'), endDate: day('2097-06-11') });
  tx.$executeRaw = jest.fn().mockResolvedValue(1) as never;
  return tx;
}

const write = async (tx: TxMock, r: HandoverRun): Promise<ItemWrite[]> => {
  const items: ItemWrite[] = [];
  await writeRest(tx as unknown as PrismaClient, NOTIFY, r, 0, items);
  return items;
};
const undo = async (tx: TxMock, r: HandoverRun, stored: Array<{ kind: string; refId: string; newRefId?: string | null; wrote: unknown }>): Promise<ItemWrite[]> => {
  tx['teacherHandoverItem']!['findMany']!.mockResolvedValue(stored.map((item) => ({ newRefId: null, ...item })));
  const items: ItemWrite[] = [];
  await undoRest(tx as unknown as PrismaClient, NOTIFY, r, 0, items);
  return items;
};
const left = (items: ItemWrite[]) => items.map((item) => `${item.kind}:${item.refId}:${item.reason}`);

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(schoolTimezone).mockResolvedValue('Europe/Stockholm');
  jest.mocked(markedIds).mockResolvedValue(new Set());
  jest.mocked(busyToTakeBack).mockResolvedValue(new Map());
});

// ------------------------------------------------------------------ uppdrag

const slot = (dayOfWeek: number) => ({ availabilityConstraint: { dayOfWeek, startTime: time('15:30'), endTime: time('16:00') } });
const duty = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  userId: FROM,
  kind: 'MENTORSKAP',
  label: 'Mentor 7A',
  minutesPerWeek: 60,
  countsAsTeaching: true,
  subjectId: null,
  studentGroupId: 'g',
  note: null,
  validFrom: null,
  validTo: null,
  slots: [slot(1), slot(4)],
  ...over,
});

describe('the duties', () => {
  it('cuts a duty that stands on both sides of the date: the old one ends the day before, the successor’s begins on it with the same times', async () => {
    const tx = txWith();
    tx['teacherDuty']!['findMany']!.mockResolvedValue([duty('d1')]);
    tx['teacherDuty']!['create']!.mockResolvedValue({ id: 'new' });
    let made = 0;
    tx['availabilityConstraint']!['create']!.mockImplementation(async () => ({ id: `c${(made += 1)}` }));

    const items = await write(tx, run({ duties: ['d1'] }));

    expect(tx['teacherDuty']!['update']).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { validTo: day('2096-09-02') } });
    expect(tx['teacherDuty']!['create']!.mock.calls[0]![0].data).toMatchObject({ userId: TO, label: 'Mentor 7A', studentGroupId: 'g', validFrom: day(AHEAD), validTo: null });
    expect(tx['availabilityConstraint']!['create']!.mock.calls.map((call) => call[0].data.userId)).toEqual([TO, TO]);
    expect(tx['teacherDutySlot']!['createMany']).toHaveBeenCalledWith({ data: [{ schoolId: 'school', teacherDutyId: 'new', availabilityConstraintId: 'c1' }, { schoolId: 'school', teacherDutyId: 'new', availabilityConstraintId: 'c2' }] });
    // The leaving teacher keeps their own times.
    expect(tx['teacherDutySlot']!['deleteMany']).not.toHaveBeenCalled();
    expect(items).toEqual([expect.objectContaining({ kind: 'DUTY', refId: 'd1', newRefId: 'new' })]);
    expect(tellNewMentors).toHaveBeenCalledTimes(1);
  });

  it('moves a duty that begins on the date or later, times and all', async () => {
    const tx = txWith();
    tx['teacherDuty']!['findMany']!.mockResolvedValue([duty('d1', { validFrom: day('2096-10-01'), kind: 'ANNAT', slots: [slot(2)] })]);
    tx['availabilityConstraint']!['create']!.mockResolvedValue({ id: 'c1' });
    const items = await write(tx, run({ duties: ['d1'] }));
    expect(tx['teacherDutySlot']!['deleteMany']).toHaveBeenCalledWith({ where: { teacherDutyId: 'd1' } });
    expect(tx['teacherDuty']!['update']).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { userId: TO } });
    expect(items).toEqual([{ kind: 'DUTY', refId: 'd1', wrote: expect.objectContaining({ g: 0 }) }]);
    expect(tellNewMentors).not.toHaveBeenCalled();
  });

  it('leaves one that is somebody else’s or gone, and writes nothing of one that is over', async () => {
    const tx = txWith();
    tx['teacherDuty']!['findMany']!.mockResolvedValue([duty('d1', { userId: 'third' }), duty('d3', { validTo: day('2096-09-01') })]);
    const items = await write(tx, run({ duties: ['d1', 'd2', 'd3'] }));
    expect(left(items)).toEqual(['DUTY_LEFT:d1:NOT_THE_LEAVING_TEACHER', 'DUTY_LEFT:d2:NOT_THE_LEAVING_TEACHER']);
    expect(tx['teacherDuty']!['update']).not.toHaveBeenCalled();
  });

  it('takes the locks of the writers by hand before anything is read for writing', async () => {
    const tx = txWith();
    await write(tx, run({ duties: [] }));
    expect(lockTeachers).toHaveBeenCalledWith(tx, [FROM, TO]);
    expect(lockStaffRow).toHaveBeenCalledWith(tx, TO, 'uppdrag');
    expect(lockSchedule).not.toHaveBeenCalled();
  });
});

describe('Ångra allt for the duties', () => {
  const stored = (old: ReturnType<typeof duty>, added: ReturnType<typeof duty> | null) => ({
    kind: 'DUTY',
    refId: old.id,
    newRefId: added?.id ?? null,
    wrote: { g: 0, f: dutyPrint(old), ...(added ? { f2: dutyPrint(added), to: null } : {}) },
  });

  it('gives a moved duty back with its times', async () => {
    const tx = txWith();
    const moved = duty('d1', { userId: TO, kind: 'ANNAT' });
    tx['teacherDuty']!['findMany']!.mockResolvedValue([moved]);
    tx['availabilityConstraint']!['create']!.mockResolvedValue({ id: 'c' });
    const items = await undo(tx, run({}), [stored(moved, null)]);
    expect(items).toEqual([]);
    expect(tx['teacherDuty']!['update']).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { userId: FROM } });
    expect(tx['availabilityConstraint']!['create']!.mock.calls[0]![0].data.userId).toBe(FROM);
  });

  it('takes a split’s new duty away and gives the old one its end back', async () => {
    const tx = txWith();
    const old = duty('d1', { validTo: day('2096-09-02') });
    const added = duty('new', { userId: TO, validFrom: day(AHEAD) });
    tx['teacherDuty']!['findMany']!.mockResolvedValue([old, added]);
    const items = await undo(tx, run({}), [stored(old, added)]);
    expect(items).toEqual([]);
    expect(tx['teacherDuty']!['delete']).toHaveBeenCalledWith({ where: { id: 'new' } });
    expect(tx['teacherDuty']!['update']).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { validTo: null } });
    expect(tellNewMentors).toHaveBeenCalledTimes(1);
  });

  it('leaves what somebody has changed since, and says so', async () => {
    const tx = txWith();
    const old = duty('d1', { validTo: day('2096-09-02') });
    const added = duty('new', { userId: TO, validFrom: day(AHEAD) });
    tx['teacherDuty']!['findMany']!.mockResolvedValue([old, { ...added, label: 'ändrat' }]);
    const items = await undo(tx, run({}), [stored(old, added)]);
    expect(left(items)).toEqual(['UNDO_LEFT:d1:ROW_CHANGED']);
    expect(tx['teacherDuty']!['delete']).not.toHaveBeenCalled();
    expect(tx['teacherDuty']!['update']).not.toHaveBeenCalled();
  });

  it('leaves a moved duty that somebody else holds now, unchanged otherwise', async () => {
    const tx = txWith();
    const moved = duty('d1', { userId: TO, kind: 'ANNAT' });
    tx['teacherDuty']!['findMany']!.mockResolvedValue([{ ...moved, userId: 'third' }]);
    expect(left(await undo(tx, run({}), [stored(moved, null)]))).toEqual(['UNDO_LEFT:d1:ROW_CHANGED']);
    expect(tx['teacherDuty']!['update']).not.toHaveBeenCalled();
  });

  it('takes no item of another step, and none put back already', async () => {
    const tx = txWith();
    const items = await undo(tx, run({}), [
      { kind: 'DUTY', refId: 'd1', wrote: { g: 1 } },
      { kind: 'DUTY', refId: 'd2', wrote: { g: 0, u: true } },
    ]);
    expect(items).toEqual([]);
    expect(tx['teacherDuty']!['findMany']).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------ rastvaktspass

const shift = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  userId: FROM,
  areaId: 'area',
  dayOfWeek: 1,
  startTime: time('12:00'),
  endTime: time('12:15'),
  validFrom: null,
  validTo: null,
  note: null,
  ...over,
});

describe('the passes', () => {
  it('cuts a pass that stands on both sides of the date on its own weekday', async () => {
    const tx = txWith();
    tx['supervisionShift']!['findMany']!.mockResolvedValue([shift('s1', { dayOfWeek: 3, note: 'Gul väst' })]);
    tx['supervisionShift']!['create']!.mockResolvedValue({ id: 'new' });
    const items = await write(tx, run({ shifts: ['s1'] }));
    // The first Wednesday from the date is the 5th: the old row ends a week before it.
    expect(tx['supervisionShift']!['update']).toHaveBeenCalledWith({ where: { id: 's1' }, data: { validTo: day('2096-08-29') } });
    expect(tx['supervisionShift']!['create']!.mock.calls[0]![0].data).toMatchObject({ userId: TO, dayOfWeek: 3, validFrom: day('2096-09-05'), validTo: null, areaId: 'area', note: 'Gul väst' });
    expect(items).toEqual([expect.objectContaining({ kind: 'SHIFT', refId: 's1', newRefId: 'new' })]);
    expect(lockShiftsForUpdate).toHaveBeenCalledWith(tx, { id: 's1' });
  });

  it('moves a pass that begins on the date or later', async () => {
    const tx = txWith();
    tx['supervisionShift']!['findMany']!.mockResolvedValue([shift('s1', { validFrom: day('2096-10-01') })]);
    const items = await write(tx, run({ shifts: ['s1'] }));
    expect(tx['supervisionShift']!['update']).toHaveBeenCalledWith({ where: { id: 's1' }, data: { userId: TO } });
    expect(items).toEqual([{ kind: 'SHIFT', refId: 's1', wrote: expect.objectContaining({ g: 0 }) }]);
  });

  it('leaves a pass with a decision from the date, one that meets the successor’s own, and one at a time the successor is vikarie', async () => {
    const tx = txWith();
    tx['supervisionShift']!['findMany']!.mockResolvedValue([
      shift('decided', { dayOfWeek: 2 }),
      shift('meets', { dayOfWeek: 3 }),
      shift('covering', { dayOfWeek: 1 }),
      shift('theirs', { userId: TO, dayOfWeek: 3, startTime: time('12:05'), endTime: time('12:20') }),
      shift('gone', { userId: 'third' }),
      shift('ended', { validTo: day('2096-09-01') }),
    ]);
    tx['supervisionCover']!['findMany']!
      // The successor's passes as vikarie, then the decisions on the leaving teacher's own.
      .mockResolvedValueOnce([{ date: day('2096-09-10'), startsAt: new Date('2096-09-10T10:05:00Z'), endsAt: new Date('2096-09-10T10:20:00Z') }])
      .mockResolvedValueOnce([{ shiftId: 'decided', date: day('2096-09-11') }, { shiftId: 'decided', date: day('2096-08-27') }]);
    const items = await write(tx, run({ shifts: ['decided', 'meets', 'covering', 'gone', 'ended'] }));
    expect(left(items)).toEqual(['SHIFT_LEFT:decided:BOARD_DECISION', 'SHIFT_LEFT:meets:SUPERVISION', 'SHIFT_LEFT:covering:BOARD_DECISION', 'SHIFT_LEFT:gone:NOT_THE_LEAVING_TEACHER']);
    expect(tx['supervisionShift']!['update']).not.toHaveBeenCalled();
    expect(lockSchedule).toHaveBeenCalledWith(tx, 'year');
  });

  // In Pröva's order: the board's word first, then the successor's own rota.
  it('says the board’s decision of a pass the successor’s rota also meets', async () => {
    const tx = txWith();
    tx['supervisionShift']!['findMany']!.mockResolvedValueOnce([shift('both')]).mockResolvedValueOnce([shift('own', { userId: TO, startTime: time('12:10'), endTime: time('12:25') })]);
    tx['supervisionCover']!['findMany']!.mockResolvedValueOnce([]).mockResolvedValueOnce([{ shiftId: 'both', date: day('2096-09-11') }]);
    expect(left(await write(tx, run({ shifts: ['both'] })))).toEqual(['SHIFT_LEFT:both:BOARD_DECISION']);
  });
});

describe('Ångra allt for the passes', () => {
  const moved = shift('s1', { userId: TO });
  const movedItem = { kind: 'SHIFT', refId: 's1', wrote: { g: 0, f: shiftPrint(moved) } };

  it('gives a moved pass back', async () => {
    const tx = txWith();
    tx['supervisionShift']!['findMany']!.mockResolvedValue([moved]);
    tx['supervisionCover']!['count']!.mockResolvedValue(0);
    const items = await undo(tx, run({}), [movedItem]);
    expect(items).toEqual([]);
    expect(tx['supervisionShift']!['update']).toHaveBeenCalledWith({ where: { id: 's1' }, data: { userId: FROM } });
  });

  it('takes a split’s new pass away and gives the old one its end back', async () => {
    const tx = txWith();
    const old = shift('s1', { validTo: day('2096-08-27') });
    const added = shift('new', { userId: TO, validFrom: day('2096-09-03') });
    tx['supervisionShift']!['findMany']!.mockResolvedValue([old, added]);
    tx['supervisionCover']!['count']!.mockResolvedValue(0);
    const items = await undo(tx, run({}), [{ kind: 'SHIFT', refId: 's1', newRefId: 'new', wrote: { g: 0, f: shiftPrint(old), f2: shiftPrint(added), to: '2097-06-11' } }]);
    expect(items).toEqual([]);
    expect(tx['supervisionShift']!['delete']).toHaveBeenCalledWith({ where: { id: 'new' } });
    expect(tx['supervisionShift']!['update']).toHaveBeenCalledWith({ where: { id: 's1' }, data: { validTo: day('2097-06-11') } });
  });

  it.each<[string, number, ReturnType<typeof shift>[], string]>([
    ['a pass the board has decided on since', 1, [moved], 'BOARD_DECISION'],
    ['a pass the leaving teacher now has another at the same time', 0, [moved, shift('other', { startTime: time('12:05'), endTime: time('12:20') })], 'SUPERVISION'],
    ['one somebody has changed', 0, [shift('s1', { userId: TO, note: 'ändrad' })], 'ROW_CHANGED'],
  ])('leaves %s', async (_name, decided, rows, reason) => {
    const tx = txWith();
    tx['supervisionShift']!['findMany']!.mockResolvedValue(rows);
    tx['supervisionCover']!['count']!.mockResolvedValue(decided);
    const items = await undo(tx, run({}), [movedItem]);
    expect(left(items)).toEqual([`UNDO_LEFT:s1:${reason}`]);
    expect(tx['supervisionShift']!['update']).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, unknown>]>([
    ['somebody else holds now', { userId: 'third' }],
    ['somebody has changed', { note: 'ändrad' }],
  ])('leaves a split whose new half %s', async (_name, over) => {
    const tx = txWith();
    const old = shift('s1', { validTo: day('2096-08-27') });
    const added = shift('new', { userId: TO, validFrom: day('2096-09-03') });
    tx['supervisionShift']!['findMany']!.mockResolvedValue([old, { ...added, ...over }]);
    tx['supervisionCover']!['count']!.mockResolvedValue(0);
    const items = await undo(tx, run({}), [{ kind: 'SHIFT', refId: 's1', newRefId: 'new', wrote: { g: 0, f: shiftPrint(old), f2: shiftPrint(added), to: null } }]);
    expect(left(items)).toEqual(['UNDO_LEFT:s1:ROW_CHANGED']);
    expect(tx['supervisionShift']!['delete']).not.toHaveBeenCalled();
  });

  it('leaves one at a time the leaving teacher now is vikarie', async () => {
    const tx = txWith();
    tx['supervisionShift']!['findMany']!.mockResolvedValue([moved]);
    tx['supervisionCover']!['count']!.mockResolvedValue(0);
    tx['supervisionCover']!['findMany']!.mockResolvedValue([{ date: day('2096-09-10'), startsAt: new Date('2096-09-10T10:05:00Z'), endsAt: new Date('2096-09-10T10:20:00Z') }]);
    expect(left(await undo(tx, run({}), [movedItem]))).toEqual(['UNDO_LEFT:s1:BOARD_DECISION']);
  });
});

// ------------------------------------------------------------------ klasslärarskap

describe('the klasslärarskap', () => {
  const appointments = [
    { id: 'a1', studentGroupId: 'c1', userId: FROM },
    { id: 'a2', studentGroupId: 'c2', userId: FROM },
    { id: 'a3', studentGroupId: 'c2', userId: TO },
  ];
  const setup = (role: Role = Role.TEACHER) => {
    const tx = txWith();
    tx['user']!['findUniqueOrThrow']!.mockResolvedValue({ role });
    tx['classTeacherAppointment']!['findMany']!.mockResolvedValue(appointments);
    tx['classTeacherAppointment']!['createManyAndReturn']!.mockResolvedValue([{ updatedAt: new Date('2096-09-01T08:00:00Z') }]);
    return tx;
  };

  it('appoints the successor now, in the name of the one who presses, and takes nothing off for a date ahead', async () => {
    const tx = setup();
    const items = await write(tx, run({ classes: ['c1', 'c2', 'c3'] }));
    expect(tx['classTeacherAppointment']!['createManyAndReturn']).toHaveBeenCalledTimes(1);
    expect(tx['classTeacherAppointment']!['createManyAndReturn']!.mock.calls[0]![0]).toMatchObject({ data: [{ studentGroupId: 'c1', userId: TO, appointedByUserId: ADMIN }], skipDuplicates: true });
    expect(tx['classTeacherAppointment']!['deleteMany']).not.toHaveBeenCalled();
    // c2 has the successor already and is left alone, without an item; c3 is not the leaving teacher's.
    expect(items).toEqual([
      { kind: 'CLASS', refId: 'c1', wrote: { g: 0, add: '2096-09-01T08:00:00.000Z' } },
      expect.objectContaining({ kind: 'CLASS_LEFT', refId: 'c3', reason: 'NOT_THE_LEAVING_TEACHER' }),
    ]);
  });

  it('takes the leaving teacher off when the date has come, also where the successor already was', async () => {
    const tx = setup();
    const items = await write(tx, run({ classes: ['c1', 'c2'] }, { fromDate: '2020-01-06' }));
    expect(tx['classTeacherAppointment']!['deleteMany']!.mock.calls.map((call) => call[0].where.id)).toEqual(['a1', 'a2']);
    expect(items.map((item) => item.wrote)).toEqual([{ g: 0, add: expect.any(String), rem: true }, { g: 0, rem: true }]);
  });

  it('leaves a class for a successor who is not a teacher, and for one who presses and cannot make an appointment run', async () => {
    const admin = setup(Role.SCHOOL_ADMIN);
    expect(left(await write(admin, run({ classes: ['c1'] })))).toEqual(['CLASS_LEFT:c1:SUCCESSOR_NOT_CLASS_TEACHER']);
    const planner = setup();
    const items = await write(planner, run({ classes: ['c1'] }, { user: { userId: ADMIN, adminProfile: 'LASARE' } as never }));
    expect(left(items)).toEqual(['CLASS_LEFT:c1:APPOINTER_CANNOT_RUN']);
    expect(planner['classTeacherAppointment']!['createManyAndReturn']).not.toHaveBeenCalled();
  });

  // The klasslärare page appointed them between the step's read and its write: the insert puts nothing in.
  it('counts an appointment somebody else made meanwhile as one that was there', async () => {
    const tx = setup();
    tx['classTeacherAppointment']!['createManyAndReturn']!.mockResolvedValue([]);
    await expect(write(tx, run({ classes: ['c1'] }))).resolves.toEqual([]);
    const past = setup();
    past['classTeacherAppointment']!['createManyAndReturn']!.mockResolvedValue([]);
    expect((await write(past, run({ classes: ['c1'] }, { fromDate: '2020-01-06' }))).map((item) => item.wrote)).toEqual([{ g: 0, rem: true }]);
  });
});

describe('Ångra allt for the klasslärarskap', () => {
  const stamp = new Date('2096-09-01T08:00:00Z');
  const item = { kind: 'CLASS', refId: 'c1', wrote: { g: 0, add: stamp.toISOString(), rem: true } };
  const setup = (rows: unknown[]) => {
    const tx = txWith();
    tx['classTeacherAppointment']!['findMany']!.mockResolvedValue(rows);
    tx['user']!['findUnique']!.mockResolvedValue({ role: 'TEACHER', isActive: true });
    tx['studentGroup']!['findUnique']!.mockResolvedValue({ kind: 'CLASS', halfOfId: null });
    return tx;
  };

  it('takes away the appointment the run made and appoints the leaving teacher again', async () => {
    const tx = setup([{ id: 'a9', userId: TO, updatedAt: stamp }]);
    expect(await undo(tx, run({}), [item])).toEqual([]);
    expect(tx['classTeacherAppointment']!['deleteMany']).toHaveBeenCalledWith({ where: { id: 'a9' } });
    expect(tx['classTeacherAppointment']!['create']!.mock.calls[0]![0].data).toMatchObject({ userId: FROM, studentGroupId: 'c1', appointedByUserId: ADMIN });
  });

  // The run's date was ahead, so the leaving teacher stayed, and an administrator has taken them off by hand as the panel asked.
  it('keeps the successor where taking them off would leave the class with no klasslärare', async () => {
    const tx = setup([{ id: 'a9', userId: TO, updatedAt: stamp }]);
    expect(left(await undo(tx, run({}), [{ ...item, wrote: { g: 0, add: stamp.toISOString() } }]))).toEqual(['UNDO_LEFT:c1:CLASS_WOULD_HAVE_NONE']);
    expect(tx['classTeacherAppointment']!['deleteMany']).not.toHaveBeenCalled();
  });

  it('takes the successor off where the class has another', async () => {
    const tx = setup([
      { id: 'a9', userId: TO, updatedAt: stamp },
      { id: 'a5', userId: 'third', updatedAt: stamp },
    ]);
    expect(await undo(tx, run({}), [{ ...item, wrote: { g: 0, add: stamp.toISOString() } }])).toEqual([]);
    expect(tx['classTeacherAppointment']!['deleteMany']).toHaveBeenCalledWith({ where: { id: 'a9' } });
  });

  it('says once that the leaving teacher cannot be appointed again, and keeps the successor', async () => {
    const tx = setup([{ id: 'a9', userId: TO, updatedAt: stamp }]);
    tx['user']!['findUnique']!.mockResolvedValue({ role: 'TEACHER', isActive: false });
    expect(left(await undo(tx, run({}), [item]))).toEqual(['UNDO_LEFT:c1:CANNOT_APPOINT']);
    expect(tx['classTeacherAppointment']!['deleteMany']).not.toHaveBeenCalled();
  });

  it('leaves an appointment somebody has made again since, and appoints nobody who is already there', async () => {
    const tx = setup([
      { id: 'a9', userId: TO, updatedAt: new Date('2096-09-02T08:00:00Z') },
      { id: 'a1', userId: FROM, updatedAt: stamp },
    ]);
    expect(left(await undo(tx, run({}), [item]))).toEqual(['UNDO_LEFT:c1:ROW_CHANGED']);
    expect(tx['classTeacherAppointment']!['deleteMany']).not.toHaveBeenCalled();
    expect(tx['classTeacherAppointment']!['create']).not.toHaveBeenCalled();
  });

  it.each<[string, { user?: unknown; group?: unknown }]>([
    ['a teacher who has left the school', { user: { role: 'TEACHER', isActive: false } }],
    ['one who is no longer a teacher', { user: { role: 'SCHOOL_ADMIN', isActive: true } }],
    ['a half class', { group: { kind: 'CLASS', halfOfId: 'whole' } }],
  ])('says it could not appoint %s again, without stopping', async (_name, { user, group }) => {
    const tx = setup([]);
    if (user) tx['user']!['findUnique']!.mockResolvedValue(user);
    if (group) tx['studentGroup']!['findUnique']!.mockResolvedValue(group);
    expect(left(await undo(tx, run({}), [{ ...item, wrote: { g: 0, rem: true } }]))).toEqual(['UNDO_LEFT:c1:CANNOT_APPOINT']);
    expect(tx['classTeacherAppointment']!['create']).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------ prov

const invigilation = (teacherId: string, examId: string, bookingId: string | null) => ({
  teacherId,
  examId,
  roomId: 'room',
  sitting: { bookingId, exam: { name: examId, windowFrom: day('2096-09-10'), windowTo: day('2096-09-14'), activity: null } },
});

describe('the tentamensvakter', () => {
  const setup = () => {
    const tx = txWith();
    tx['exam']!['findUnique']!.mockResolvedValue({ activity: { id: 'activity', batchId: 'batch', removedAt: null } });
    return tx;
  };

  it('swaps the invigilator, makes the successor the classes’ teacher of the activity and syncs its lessons', async () => {
    const tx = setup();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([invigilation(FROM, 'e1', null)]);
    tx['scheduleActivityTeacher']!['findMany']!.mockResolvedValue([
      { activityId: 'activity', studentGroupId: '7A', teacherId: FROM, role: 'LEAD' },
      { activityId: 'activity', studentGroupId: '7B', teacherId: FROM, role: 'ASSISTANT' },
      { activityId: 'activity', studentGroupId: '7C', teacherId: FROM, role: 'LEAD' },
      { activityId: 'activity', studentGroupId: '7B', teacherId: TO, role: 'ASSISTANT' },
      { activityId: 'activity', studentGroupId: '7C', teacherId: TO, role: 'ASSISTANT' },
    ]);

    const items = await write(tx, run({ exams: ['e1'] }));

    expect(tx['examInvigilator']!['deleteMany']).toHaveBeenCalledWith({ where: { examId: 'e1', roomId: 'room', teacherId: FROM } });
    expect(tx['examInvigilator']!['create']).toHaveBeenCalledWith({ data: { examId: 'e1', roomId: 'room', teacherId: TO, schoolId: 'school' } });
    // 7A had no successor row: one is made with the role; 7C had one as assistant and takes the lead over.
    expect(tx['scheduleActivityTeacher']!['create']!.mock.calls.map((call) => call[0].data.studentGroupId)).toEqual(['7A']);
    expect(tx['scheduleActivityTeacher']!['updateMany']).toHaveBeenCalledWith({ where: { activityId: 'activity', studentGroupId: '7C', teacherId: TO }, data: { role: 'LEAD' } });
    expect(syncReplacementsInTransaction).toHaveBeenCalledWith(tx, 'school', 'batch');
    expect(items).toEqual([{ kind: 'EXAM', refId: 'e1', wrote: { g: 0, room: 'room', t: [['7A', 'LEAD', null], ['7B', 'ASSISTANT', 'ASSISTANT'], ['7C', 'LEAD', 'ASSISTANT']] } }]);
  });

  // The planner asks who is free and then writes under this lock: without it, it could name the successor for a sitting at the hour of one given here.
  it('takes the exam planner’s lock before it locks an exam', async () => {
    const tx = setup();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([invigilation(FROM, 'e1', null)]);
    await write(tx, run({ exams: ['e1'] }));
    const raw = tx.$executeRaw as unknown as jest.Mock;
    const locked = raw.mock.calls.findIndex((call) => String((call[0] as readonly string[]).join('')).includes('exam-apply'));
    expect(locked).toBeGreaterThanOrEqual(0);
    const rows = tx.$queryRaw as unknown as jest.Mock;
    expect(raw.mock.invocationCallOrder[locked]!).toBeLessThan(rows.mock.invocationCallOrder[0]!);
  });

  it('swaps only the invigilator of an exam with no standing activity', async () => {
    const tx = setup();
    tx['exam']!['findUnique']!.mockResolvedValue({ activity: { id: 'activity', batchId: 'batch', removedAt: new Date() } });
    tx['examInvigilator']!['findMany']!.mockResolvedValue([invigilation(FROM, 'e1', null)]);
    const items = await write(tx, run({ exams: ['e1'] }));
    expect(items).toEqual([{ kind: 'EXAM', refId: 'e1', wrote: { g: 0, room: 'room', t: [] } }]);
    expect(syncReplacementsInTransaction).not.toHaveBeenCalled();
  });

  it('leaves one the successor cannot take, one that is not the leaving teacher’s, and says nothing of one before the date', async () => {
    const tx = setup();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([invigilation(FROM, 'e1', null), invigilation(TO, 'e1', null), invigilation(FROM, 'e2', 'b2')]);
    tx['roomBooking']!['findMany']!.mockResolvedValue([{ id: 'b2', startsAt: new Date('2096-08-30T08:00:00Z'), endsAt: new Date('2096-08-30T09:00:00Z') }]);
    const items = await write(tx, run({ exams: ['e1', 'e2', 'e3'] }));
    expect(left(items)).toEqual(['EXAM_LEFT:e1:SUCCESSOR_ALREADY', 'EXAM_LEFT:e3:NOT_THE_LEAVING_TEACHER']);
    expect(tx['examInvigilator']!['create']).not.toHaveBeenCalled();
  });

  // The same lock, the other way round: the planner must not name the one who left between the question and the swap.
  it('takes the exam planner’s lock before it asks whether the one who left is busy', async () => {
    const tx = setup();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([{ teacherId: TO, roomId: 'room' }]);
    await undo(tx, run({}), [{ kind: 'EXAM', refId: 'e1', wrote: { g: 0, room: 'room', t: [] } }]);
    const raw = tx.$executeRaw as unknown as jest.Mock;
    const locked = raw.mock.calls.findIndex((call) => String((call[0] as readonly string[]).join('')).includes('exam-apply'));
    expect(locked).toBeGreaterThanOrEqual(0);
    expect(raw.mock.invocationCallOrder[locked]!).toBeLessThan(jest.mocked(busyToTakeBack).mock.invocationCallOrder[0]!);
  });

  it('keeps the vakt where the one who left is busy then, asked as Pröva asks', async () => {
    const tx = setup();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([{ teacherId: TO, roomId: 'room' }]);
    jest.mocked(busyToTakeBack).mockResolvedValue(new Map([['e1', [{ kind: 'EXAM' }]]]));
    expect(left(await undo(tx, run({}), [{ kind: 'EXAM', refId: 'e1', wrote: { g: 0, room: 'room', t: [] } }]))).toEqual(['UNDO_LEFT:e1:LEAVING_BUSY']);
    expect(busyToTakeBack).toHaveBeenCalledWith(tx, expect.objectContaining({ holderId: TO, toId: FROM, examIds: ['e1'] }));
    expect(tx['examInvigilator']!['create']).not.toHaveBeenCalled();
  });

  it('gives the vakt and the activity’s teachers back', async () => {
    const tx = setup();
    tx['examInvigilator']!['findMany']!.mockResolvedValue([{ teacherId: TO, roomId: 'room' }]);
    const stored = { kind: 'EXAM', refId: 'e1', wrote: { g: 0, room: 'room', t: [['7A', 'LEAD', null], ['7C', 'LEAD', 'ASSISTANT']] } };
    expect(await undo(tx, run({}), [stored])).toEqual([]);
    expect(tx['examInvigilator']!['create']).toHaveBeenCalledWith({ data: { examId: 'e1', roomId: 'room', teacherId: FROM, schoolId: 'school' } });
    expect(tx['scheduleActivityTeacher']!['deleteMany']).toHaveBeenCalledWith({ where: { activityId: 'activity', studentGroupId: '7A', teacherId: TO } });
    expect(tx['scheduleActivityTeacher']!['updateMany']).toHaveBeenCalledWith({ where: { activityId: 'activity', studentGroupId: '7C', teacherId: TO }, data: { role: 'ASSISTANT' } });
    expect(tx['scheduleActivityTeacher']!['createMany']!.mock.calls[0]![0]).toMatchObject({ data: [{ teacherId: FROM, role: 'LEAD', studentGroupId: '7A' }], skipDuplicates: true });
    expect(syncReplacementsInTransaction).toHaveBeenCalledWith(tx, 'school', 'batch');
  });

  it.each<[string, unknown[]]>([
    ['another has been given the room since', [{ teacherId: 'third', roomId: 'room' }]],
    ['the successor was moved to another room', [{ teacherId: TO, roomId: 'other' }]],
    ['the leaving teacher is back already', [{ teacherId: TO, roomId: 'room' }, { teacherId: FROM, roomId: 'room' }]],
  ])('leaves it when %s', async (_name, rows) => {
    const tx = setup();
    tx['examInvigilator']!['findMany']!.mockResolvedValue(rows);
    expect(left(await undo(tx, run({}), [{ kind: 'EXAM', refId: 'e1', wrote: { g: 0, room: 'room', t: [] } }]))).toEqual(['UNDO_LEFT:e1:ROW_CHANGED']);
    expect(tx['examInvigilator']!['create']).not.toHaveBeenCalled();
  });
});
