import { testUser } from '../../test/utils/prisma-mock';
import { Prisma } from '@prisma/client';
import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { blankLesson, type ExchangeLesson } from './exchange-model';
import { writeCsv } from './csv';
import { lessonsToTable } from './lesson-table';
import { writeXlsx } from './xlsx';
import { readZip } from './zip';
import { documentOf, IMPORT_HAS_REFUSALS, IMPORT_PLAN_CHANGED, ScheduleExchangeService } from './exchange.service';
import { indexContext, type PlanContext } from './exchange-plan';
import * as exchangeFiles from './exchange-files';
import { hasPersonalNumber } from './file-safety';

jest.mock('../year-rollover/projected-rosters', () => ({ rostersOfYear: jest.fn().mockResolvedValue({ kind: 'CURRENT' }) }));
jest.mock('../optimization/room-eligibility', () => ({
  loadRosters: jest.fn().mockResolvedValue({}),
  gradeSpanOf: jest.fn((_rosters: unknown, ids: string[]) => ({ 'g-7a': { min: 7, max: 7 }, 'g-7b': { min: 7, max: 7 } })[ids[0]!] ?? null),
  // What a lesson asks of its room: one pupil, the years of the classes (both are in year 7), and the kind the subject demands.
  roomNeedsOf: jest.fn((_rosters: unknown, _attendance: unknown, subject: { requiredRoomTypeId: string | null }) => ({ studentGroupSize: 1, minGradeLevel: 7, maxGradeLevel: 7, requiredRoomTypeId: subject.requiredRoomTypeId })),
}));
jest.mock('../publication/publish-mode', () => ({
  ...jest.requireActual('../publication/publish-mode'),
  enterGrundschemaWrite: jest.fn().mockResolvedValue('DIRECT'),
  publishModeOf: jest.fn().mockResolvedValue('DIRECT'),
}));
jest.mock('../optimization/regeneration-lock', () => ({
  ...jest.requireActual('../optimization/regeneration-lock'),
  lockYearForRegeneration: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../access-log/access-log', () => ({ ...jest.requireActual('../access-log/access-log'), recordRead: jest.fn().mockResolvedValue(undefined) }));

import { enterGrundschemaWrite, publishModeOf } from '../publication/publish-mode';
import { lockYearForRegeneration, scheduleBusy } from '../optimization/regeneration-lock';
import { recordRead } from '../access-log/access-log';

/** Every entry of a zip (an xlsx, an Untis GPU archive) as one text. */
const readZipText = (body: Buffer): string =>
  [...readZip(body, { maxEntryBytes: 1 << 26, maxTotalBytes: 1 << 27, maxEntries: 500 }).values()].map((entry) => entry.toString('utf8')).join('\n');

const SCHOOL = 'school-1';
const YEAR = 'year-1';
const user: AuthenticatedUser = { authId: 'a', role: Role.SCHOOL_ADMIN, userId: 'u-admin', schoolId: SCHOOL, channel: 'WEB' };

const time = (hh: number, mm = 0) => new Date(Date.UTC(1970, 0, 1, hh, mm));
const date = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function masterRow(over: Record<string, unknown> = {}) {
  return {
    id: 'm1',
    studentGroupId: 'g-7a',
    subjectId: 's-ma',
    teacherId: 't-abe',
    coTeacherId: null,
    roomId: 'r-101',
    dayOfWeek: 1,
    startTime: time(8, 10),
    endTime: time(9, 10),
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isLocked: false,
    isGenerated: true,
    exemptFrom: [],
    extraGroups: [],
    participants: [],
    ...over,
  };
}

function world(over: { lessons?: unknown[]; requirements?: unknown[]; blocks?: unknown[]; frames?: unknown[]; rasts?: unknown[]; lunch?: unknown; sittings?: unknown[]; conflicts?: unknown[]; rooms?: unknown[]; subjects?: unknown[]; roomRules?: unknown[] } = {}) {
  const tx = {
    // lockYearForImport: the setting it puts back, and the statements that set it and take the lock.
    $queryRaw: jest.fn().mockResolvedValue([{ previous: '0' }]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    // Asked under the year's lock: no handover of the year is going.
    teacherHandover: { count: jest.fn().mockResolvedValue(0) },
    academicYear: {
      findUnique: jest.fn().mockResolvedValue({
        id: YEAR,
        schoolId: SCHOOL,
        name: '2026/2027',
        startDate: date('2026-08-17'),
        endDate: date('2027-06-11'),
        isActive: true,
        predecessorId: null,
        gradeNumbering: 'NIOARIG',
        school: { name: 'Högstadieskolan' },
      }),
    },
    studentGroup: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'g-7a', name: '7A', kind: 'CLASS', gradeLevel: 7, halfOfId: null },
        { id: 'g-7b', name: '7B', kind: 'CLASS', gradeLevel: 7, halfOfId: null },
      ]),
    },
    subject: {
      findMany: jest.fn().mockResolvedValue(
        over.subjects ?? [
          { id: 's-ma', name: 'Matematik', code: 'MA' },
          { id: 's-sv', name: 'Svenska', code: 'SV' },
        ],
      ),
    },
    room: { findMany: jest.fn().mockResolvedValue(over.rooms ?? [{ id: 'r-101', name: 'A101', code: null }, { id: 'r-102', name: 'A102', code: null }]) },
    // The school's LOCK rules for rooms (roomLockRulesOf): none unless a test gives some.
    roomPreference: { findMany: jest.fn().mockResolvedValue(over.roomRules ?? []) },
    roomPreferenceRoom: { findMany: jest.fn().mockResolvedValue([]) },
    user: {
      findMany: jest.fn().mockResolvedValue([
        { id: 't-abe', firstName: 'Anna', lastName: 'Berg', email: 'anna@skolan.example', isActive: true },
        { id: 't-blu', firstName: 'Bo', lastName: 'Lund', email: 'bo@skolan.example', isActive: true },
        { id: 't-nosig', firstName: 'Nina', lastName: 'Utan', email: 'nina@skolan.example', isActive: true },
        { id: 't-oga', firstName: 'Olle', lastName: 'Gammal', email: 'olle@skolan.example', isActive: false },
      ]),
    },
    teacherEmployment: {
      findMany: jest.fn().mockResolvedValue([
        { userId: 't-abe', signature: 'ABE' },
        { userId: 't-blu', signature: ' BLU ' },
        { userId: 't-nosig', signature: null },
        { userId: 't-oga', signature: 'OGA' },
      ]),
    },
    masterLesson: {
      findMany: jest.fn().mockResolvedValue(over.lessons ?? []),
      count: jest.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(1),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    masterLessonGroup: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    scheduleChangeLog: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    frameTime: { findMany: jest.fn().mockResolvedValue(over.frames ?? []) },
    rast: { findMany: jest.fn().mockResolvedValue(over.rasts ?? []) },
    lunchSetting: { findUnique: jest.fn().mockResolvedValue(over.lunch ?? null) },
    lunchServing: { findMany: jest.fn().mockResolvedValue([]) },
    lunchSitting: { findMany: jest.fn().mockResolvedValue(over.sittings ?? []) },
    teachingRequirement: { findMany: jest.fn().mockResolvedValue(over.requirements ?? []), create: jest.fn().mockResolvedValue({}), createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    personProtection: { findMany: jest.fn().mockResolvedValue([]) },
    teachingBlock: {
      findMany: jest.fn().mockResolvedValue(over.blocks ?? []),
      create: jest.fn().mockImplementation(({ data }: { data: { name: string } }) => Promise.resolve({ id: `b-${data.name}`, name: data.name })),
    },
  };
  const prisma = { withRls: jest.fn((_user: unknown, fn: (tx: unknown) => unknown) => fn(tx)) };
  const masterLessons = { findConflicts: jest.fn().mockResolvedValue(over.conflicts ?? []) };
  const realtime = { notifyMasterTimetableChanged: jest.fn() };
  const service = new ScheduleExchangeService(prisma as never, realtime as never, masterLessons as never);
  return { service, tx, prisma, masterLessons, realtime };
}

const base = (over: Partial<ExchangeLesson> = {}): ExchangeLesson =>
  blankLesson({ ref: '', group: '7A', subject: 'Matematik', day: 1, start: '08:10', end: '09:10', room: 'A101', teachers: [{ short: 'ABE', name: null, email: null, id: null }], ...over });

/** An upload the way the controller hands it over: a CSV written by the codec the page's export uses. */
function csv(lessons: ExchangeLesson[]): { name: string; bytes: Buffer }[] {
  const doc = { school: 'x', year: { name: '2026/2027', start: '2026-08-17', end: '2027-06-11' }, lessons, groups: [], subjects: [], rooms: [], teachers: [] };
  return [{ name: 'schema.csv', bytes: Buffer.from(writeCsv(lessonsToTable(doc)), 'utf8') }];
}

const preview = (service: ScheduleExchangeService, lessons: ExchangeLesson[]) =>
  service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files: csv(lessons) }, user);

beforeEach(() => {
  jest.clearAllMocks();
  (enterGrundschemaWrite as jest.Mock).mockResolvedValue('DIRECT');
  (publishModeOf as jest.Mock).mockResolvedValue('DIRECT');
});

describe('ScheduleExchangeService.saveAsVersion (Ett schema som start, M9)', () => {
  /** The world, with the version a save creates. */
  function saving(over: Parameters<typeof world>[0] = {}) {
    const w = world(over);
    (w.tx as unknown as Record<string, unknown>)['scheduleVersion'] = {
      create: jest.fn().mockImplementation(({ data }: { data: { name: string } }) => Promise.resolve({ id: 'v-new', name: data.name })),
    };
    return w as typeof w & { tx: typeof w.tx & { scheduleVersion: { create: jest.Mock } } };
  }
  const save = (service: ScheduleExchangeService, lessons: ExchangeLesson[], name = 'schema.csv') =>
    service.saveAsVersion({ academicYearId: YEAR, format: 'TABLE_CSV', files: csv(lessons).map((file) => ({ ...file, name })) }, user);

  it('saves the lessons of the file as a version of the machine’s own lessons, not locked, and names it after the file', async () => {
    const { service, tx } = saving();

    const saved = await save(service, [base(), base({ day: 3, start: '10:00', end: '11:00' })], 'Untis 2026.csv');

    expect(saved).toEqual({ versionId: 'v-new', name: 'Inläst ur fil: Untis 2026.csv', lessonCount: 2, read: 2, unreadable: 0, unresolved: {} });
    const data = tx.scheduleVersion.create.mock.calls[0]![0].data as { schoolId: string; academicYearId: string; createdById: string; lessonCount: number; lessons: Record<string, unknown>[] };
    expect(data).toMatchObject({ schoolId: SCHOOL, academicYearId: YEAR, createdById: 'u-admin', lessonCount: 2 });
    expect(data.lessons).toHaveLength(2);
    expect(data.lessons[0]).toMatchObject({
      subjectId: 's-ma',
      studentGroupId: 'g-7a',
      teacherId: 't-abe',
      roomId: 'r-101',
      dayOfWeek: 1,
      startTime: '08:10',
      endTime: '09:10',
      isLocked: false,
      isGenerated: true,
      isParked: false,
      recurrence: 'ALL_WEEKS',
    });
  });

  it('writes nothing of the school’s: no lesson, no post, no block, no change log, no lock, and no clash scan', async () => {
    const { service, tx, masterLessons, realtime } = saving();

    await save(service, [base(), base({ day: 3 })]);

    expect(tx.masterLesson.createMany).not.toHaveBeenCalled();
    expect(tx.teachingRequirement.create).not.toHaveBeenCalled();
    expect(tx.teachingRequirement.createMany).not.toHaveBeenCalled();
    expect(tx.teachingBlock.create).not.toHaveBeenCalled();
    expect(tx.scheduleChangeLog.createMany).not.toHaveBeenCalled();
    expect(masterLessons.findConflicts).not.toHaveBeenCalled();
    expect(enterGrundschemaWrite).not.toHaveBeenCalled();
    expect(lockYearForRegeneration).not.toHaveBeenCalled();
    expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
  });

  it('leaves out, and counts by the refusal’s code, a row that names what the year does not have', async () => {
    const { service, tx } = saving();

    const saved = await save(service, [base(), base({ group: '9Z', day: 2 }), base({ subject: 'Slöjd', day: 3 }), base({ day: 4 })]);

    expect(saved.lessonCount).toBe(2);
    expect(saved.read).toBe(4);
    expect(saved.unresolved).toEqual({ UNKNOWN_GROUP: 1, UNKNOWN_SUBJECT: 1 });
    expect((tx.scheduleVersion.create.mock.calls[0]![0].data as { lessons: unknown[] }).lessons).toHaveLength(2);
  });

  it('carries the weeks a lesson ran, and a lesson of several classes with its classes, which a start leaves to the week as it stands', async () => {
    const { service, tx } = saving();

    await save(service, [
      base({ weeks: 'ODD', from: '2026-08-17', to: '2026-12-18' }),
      base({ day: 2, extraGroups: ['7B'] }),
    ]);

    const lessons = (tx.scheduleVersion.create.mock.calls[0]![0].data as { lessons: Record<string, unknown>[] }).lessons;
    expect(lessons[0]).toMatchObject({ recurrence: 'ODD_WEEKS', startDate: '2026-08-17', endDate: '2026-12-18' });
    expect(lessons[1]).toMatchObject({ extraGroupIds: ['g-7b'] });
  });

  it('saves a lesson that runs from the year’s first day to its last as a lesson with no dates, the way a post of every week has none, and keeps any other dates', async () => {
    const { service, tx } = saving();

    await save(service, [
      base({ from: '2026-08-17', to: '2027-06-11' }),
      base({ day: 2, from: '2026-08-17', to: '2026-12-18' }),
      base({ day: 3, from: '2027-01-11', to: '2027-06-11' }),
    ]);

    const lessons = (tx.scheduleVersion.create.mock.calls[0]![0].data as { lessons: Record<string, unknown>[] }).lessons;
    expect(lessons[0]).toMatchObject({ startDate: null, endDate: null });
    expect(lessons[1]).toMatchObject({ startDate: '2026-08-17', endDate: '2026-12-18' });
    expect(lessons[2]).toMatchObject({ startDate: '2027-01-11', endDate: '2027-06-11' });
  });

  it('records the read of the teachers it matched, as a preview does', async () => {
    const { service, tx } = saving();

    await save(service, [base()]);

    expect(recordRead).toHaveBeenCalledWith(tx, 'PEOPLE', new Set(['t-abe']), 'WEB');
  });

  it('keeps a file name to one short line with no personnummer in it', async () => {
    const { service } = saving();

    const saved = await save(service, [base()], `schema   ${'x'.repeat(200)} 19121212-1212.csv`);

    expect(saved.name.length).toBeLessThanOrEqual(120);
    expect(saved.name).not.toMatch(/\s{2}/);
    expect(hasPersonalNumber(saved.name)).toBe(false);
  });

  it('refuses a file none of whose rows fits the year, with how many it read and why, and saves no version of no lesson', async () => {
    const { service, tx } = saving();

    const thrown = await save(service, [base({ group: '9Z' }), base({ group: '9Y', day: 2 })]).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(BadRequestException);
    expect((thrown as BadRequestException).getResponse()).toMatchObject({
      code: 'IMPORT_NO_ROW_FITS_THE_YEAR',
    });
    // The two the sentence and a client read; why each row was left out is what a preview says.
    expect((thrown as BadRequestException).getResponse()).toHaveProperty('params', { read: 2, unreadable: 0 });
    expect(tx.scheduleVersion.create).not.toHaveBeenCalled();
    expect(recordRead).not.toHaveBeenCalled();
  });

  it('refuses a file that cannot be read with the same 400 and code a preview gives, before it reads the school', async () => {
    const { service, tx } = saving();

    const thrown = await service
      .saveAsVersion({ academicYearId: YEAR, format: 'TABLE_CSV', files: [{ name: 'x.csv', bytes: Buffer.from([0xff, 0xfe, 0x00]) }] }, user)
      .catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(BadRequestException);
    expect(tx.scheduleVersion.create).not.toHaveBeenCalled();
  });
});

describe('ScheduleExchangeService.preview', () => {
  it('plans a new lesson, derives its post, and writes nothing', async () => {
    const { service, tx, masterLessons } = world();
    const plan = await preview(service, [base(), base({ day: 3 })]);
    expect(plan.canApply).toBe(true);
    expect(plan.summary).toMatchObject({ rows: 2, create: 2, unchanged: 0, refused: 0, unreadable: 0, notInFile: 0 });
    expect(plan.rows.map((r) => r.action)).toEqual(['CREATE', 'CREATE']);
    expect(plan.requirements).toHaveLength(1);
    expect(plan.requirements[0]).toMatchObject({ action: 'CREATE', groupName: '7A', subjectName: 'Matematik', lessonsPerWeek: 2, minutesPerLesson: 60, teacherId: 't-abe' });
    expect(masterLessons.findConflicts).toHaveBeenCalledTimes(2);
    expect(tx.masterLesson.createMany).not.toHaveBeenCalled();
    expect(tx.teachingRequirement.create).not.toHaveBeenCalled();
    // The teachers it matched are read about other people, so the read is recorded.
    expect(recordRead).toHaveBeenCalledWith(tx, 'PEOPLE', new Set(['t-abe']), 'WEB');
  });

  it('says once how many of the lessons the file would write stand in a room the generator would not choose, and why, and refuses none of them (g771 L4)', async () => {
    const rooms = [
      { id: 'r-101', name: 'A101', code: null, capacity: null, roomTypeId: 'klass', minGradeLevel: null, maxGradeLevel: null, building: null },
      { id: 'r-102', name: 'A102', code: null, capacity: null, roomTypeId: null, minGradeLevel: 8, maxGradeLevel: 9, building: null },
      { id: 'r-103', name: 'A103', code: null, capacity: 0, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null },
      { id: 'r-104', name: 'A104', code: null, capacity: null, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null },
    ];
    const subjects = [
      { id: 's-ma', name: 'Matematik', code: 'MA', requiredRoomTypeId: 'gym' },
      { id: 's-sv', name: 'Svenska', code: 'SV', requiredRoomTypeId: null },
    ];
    // Svenska is the school's rule for r-102 alone (a rule that names rooms: `roomPreferenceRoom`).
    const roomRules = [{ id: 'rule-1', subjectId: 's-sv', minGradeLevel: null, maxGradeLevel: null, roomTypeId: null }];
    const w = world({ rooms, subjects, roomRules });
    w.tx.roomPreferenceRoom.findMany.mockResolvedValue([{ preferenceId: 'rule-1', roomId: 'r-102' }]);
    const plan = await preview(w.service, [
      base({ day: 1, room: 'A101' }), // Matematik needs a gymnasium: the kind
      base({ subject: 'Svenska', day: 2, room: 'A102' }), // a room for years 8–9, for 7A
      base({ subject: 'Svenska', day: 3, room: 'A103' }), // no seat at all
      base({ group: '7B', subject: 'Svenska', day: 4, room: 'A104' }), // the school's rule names another room for Svenska
      base({ group: '7B', subject: 'Svenska', day: 5, room: 'A101' }), // the same rule, in a room that is of no kind that the subject needs: the rule is the reason
    ]);
    expect(plan.canApply).toBe(true);
    expect(plan.summary).toMatchObject({ create: 5, refused: 0 });
    const said = plan.warnings.filter((warning) => warning.code === 'ROOMS_NOT_ALLOWED');
    expect(said).toHaveLength(1);
    expect(said[0]!.params).toEqual({ lessons: 5, kind: 1, seats: 1, years: 1, lock: 2 });
    expect(said[0]!.detail).toContain('5 av lektionerna');
    expect(said[0]!.detail).toContain('1 av fel sort, 1 med för få platser, 1 för andra årskurser, 2 mot skolans regler för salar');
  });

  it('names only the reasons that are not nought: a file with one kind of room that fails says that kind alone (g771b F8)', async () => {
    const rooms = [{ id: 'r-101', name: 'A101', code: null, capacity: null, roomTypeId: 'klass', minGradeLevel: null, maxGradeLevel: null, building: null }];
    const subjects = [
      { id: 's-ma', name: 'Matematik', code: 'MA', requiredRoomTypeId: 'gym' },
      { id: 's-sv', name: 'Svenska', code: 'SV', requiredRoomTypeId: null },
    ];
    const w = world({ rooms, subjects });
    const plan = await preview(w.service, [base({ day: 1, room: 'A101' })]);
    const said = plan.warnings.filter((warning) => warning.code === 'ROOMS_NOT_ALLOWED');
    expect(said[0]!.params).toEqual({ lessons: 1, kind: 1, seats: 0, years: 0, lock: 0 });
    expect(said[0]!.detail).toContain('1 av lektionerna i filen står i en sal som generatorn inte skulle välja: 1 av fel sort. ');
    expect(said[0]!.detail).not.toContain('0 ');
  });

  it('says nothing of rooms when every lesson of the file stands in a room the generator would choose', async () => {
    const { service } = world();
    const plan = await preview(service, [base(), base({ day: 3 })]);
    expect(plan.warnings.filter((warning) => warning.code === 'ROOMS_NOT_ALLOWED')).toEqual([]);
  });

  it('gives the same fingerprint for the same file and another when the file differs', async () => {
    const { service } = world();
    const a = await preview(service, [base()]);
    const b = await preview(service, [base()]);
    const c = await preview(service, [base({ day: 2 })]);
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(c.fingerprint).not.toBe(a.fingerprint);
  });

  it('names every row it cannot place and does not ask the clash scan about it', async () => {
    const { service, masterLessons } = world();
    const plan = await preview(service, [
      base({ group: '9Z' }),
      base({ teachers: [{ short: 'NOPE', name: null, email: null, id: null }], day: 2 }),
      base({ room: 'Aulan', day: 3 }),
      base({ day: 4 }),
    ]);
    expect(plan.canApply).toBe(false);
    expect(plan.summary).toMatchObject({ create: 1, refused: 3 });
    // The table is written sorted (class, day, start), and read in that order.
    expect(plan.rows.map((r) => [r.action, r.refusals.map((x) => x.code)])).toEqual([
      ['REFUSED', ['UNKNOWN_TEACHER']],
      ['REFUSED', ['UNKNOWN_ROOM']],
      ['CREATE', []],
      ['REFUSED', ['UNKNOWN_GROUP']],
    ]);
    expect(masterLessons.findConflicts).toHaveBeenCalledTimes(1);
  });

  it('refuses a row that repeats an earlier one', async () => {
    const { service } = world();
    const plan = await preview(service, [base(), base()]);
    expect(plan.rows[1]!.refusals.map((r) => r.code)).toEqual(['DUPLICATE_ROW']);
    expect(plan.rows[1]!.refusals[0]!.params).toEqual({ first: plan.rows[0]!.ref });
  });

  it('reports a lesson the school already has as unchanged, and one with other content as refused, naming what differs', async () => {
    const { service, masterLessons } = world({ lessons: [masterRow(), masterRow({ id: 'm2', dayOfWeek: 2 })] });
    const plan = await preview(service, [base(), base({ day: 2, room: 'A102' }), base({ day: 5 })]);
    expect(plan.rows.map((r) => r.action)).toEqual(['UNCHANGED', 'REFUSED', 'CREATE']);
    expect(plan.rows[1]!.changes).toEqual(['sal']);
    expect(plan.rows[1]!.refusals[0]).toMatchObject({ code: 'EXISTS_DIFFERENT', params: { changes: 'sal' } });
    expect(plan.summary).toMatchObject({ unchanged: 1, refused: 1, create: 1, notInFile: 0 });
    // Only the new row meets the clash scan: the school's own lessons are not re-judged.
    expect(masterLessons.findConflicts).toHaveBeenCalledTimes(1);
  });

  it('counts the school’s lessons that the file does not mention', async () => {
    const { service } = world({ lessons: [masterRow(), masterRow({ id: 'm2', dayOfWeek: 2 })] });
    const plan = await preview(service, [base()]);
    expect(plan.summary).toMatchObject({ unchanged: 1, notInFile: 1 });
  });

  it('turns the clash scan’s answers into refusals that name the other lesson, the school’s or an earlier row', async () => {
    const { service, masterLessons } = world({ lessons: [masterRow({ id: 'm9', dayOfWeek: 2, subjectId: 's-sv' })] });
    masterLessons.findConflicts
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { kind: 'TEACHER', message: 'Teacher already teaches Svenska in this slot.', masterLessonId: 'm9' },
        { kind: 'ROOM', message: 'Room is already booked.', masterLessonId: 'import:0' },
        { kind: 'GROUP', message: 'The group already has it.' },
        { kind: 'AVAILABILITY', message: 'The teacher is unavailable in this slot.' },
        { kind: 'GROUP', message: 'x', masterLessonId: 'gone' },
      ]);
    const plan = await preview(service, [base(), base({ day: 2, room: 'A102', ref: 'x' })]);
    const refusals = plan.rows[1]!.refusals;
    expect(refusals.map((r) => r.code)).toEqual(['CLASH_TEACHER', 'CLASH_ROOM', 'CLASH_GROUP', 'CLASH_AVAILABILITY', 'CLASH_GROUP']);
    expect(refusals[0]!.params['with']).toBe('Svenska för 7A tis 08:10');
    expect(refusals[1]!.params['with']).toBe(plan.rows[0]!.ref);
    expect(refusals[2]!.params['with']).toBe('en regel');
    expect(refusals[4]!.params['with']).toBe('en annan lektion');
    expect(plan.canApply).toBe(false);
  });

  it('holds a row against the rows accepted before it, on its own day only', async () => {
    const { service, masterLessons } = world();
    await preview(service, [base(), base({ day: 1, start: '10:00', end: '11:00' }), base({ day: 2 })]);
    const alongside = (call: number) => (masterLessons.findConflicts.mock.calls[call]![4] as { alongside: { id: string }[] }).alongside.map((a) => a.id);
    expect(alongside(0)).toEqual([]);
    expect(alongside(1)).toEqual(['import:0']);
    expect(alongside(2)).toEqual([]);
    const candidate = masterLessons.findConflicts.mock.calls[0]![3] as Record<string, unknown>;
    expect(candidate).toMatchObject({ dayOfWeek: 1, startMinutes: 490, endMinutes: 550, teacherId: 't-abe', roomId: 'r-101', recurrence: 'ALL_WEEKS', startDate: null });
  });

  it('refuses a lesson outside the frame, over a rast, or on the generator’s lunch, before the clash scan', async () => {
    const { service, masterLessons } = world({
      frames: [{ minGradeLevel: 7, maxGradeLevel: 9, dayOfWeek: null, startTime: time(8), endTime: time(15) }],
      rasts: [{ name: 'Rast', minGradeLevel: 7, maxGradeLevel: 9, dayOfWeek: null, startTime: time(9, 40), endTime: time(10) }],
      sittings: [{ studentGroupId: 'g-7a', dayOfWeek: 3, startTime: time(11), endTime: time(11, 30) }],
    });
    const plan = await preview(service, [
      base({ start: '14:30', end: '15:30' }),
      base({ day: 2, start: '09:30', end: '10:30' }),
      base({ day: 3, start: '10:40', end: '11:40' }),
    ]);
    expect(plan.rows.map((r) => r.refusals.map((x) => x.code))).toEqual([['OUTSIDE_FRAME'], ['IN_RAST'], ['ON_LUNCH_SITTING']]);
    expect(masterLessons.findConflicts).not.toHaveBeenCalled();
  });

  it('holds a lesson to the meal of its own weeks when the class eats at another time in another part of the läsår (20270209090000)', async () => {
    // Wednesday: 11:00–11:30 in the autumn (to Sunday 2026-12-20), 11:30–12:00 from Monday 2027-01-11.
    const meals = [
      { studentGroupId: 'g-7a', dayOfWeek: 3, startTime: time(11), endTime: time(11, 30), startDate: null, endDate: date('2026-12-20') },
      { studentGroupId: 'g-7a', dayOfWeek: 3, startTime: time(11, 30), endTime: time(12), startDate: date('2027-01-11'), endDate: null },
    ];
    const codes = async (lesson: Partial<ExchangeLesson>) => {
      const { service, tx } = world({ sittings: meals });
      const plan = await preview(service, [base({ day: 3, ...lesson })]);
      // The weeks come from the query's own columns: the service asks for them.
      expect(tx.lunchSitting.findMany).toHaveBeenCalledWith({
        where: { academicYearId: YEAR },
        select: expect.objectContaining({ startDate: true, endDate: true }),
      });
      return plan.rows[0]!.refusals.map((r) => r.code);
    };
    // 11:30–12:30 is on the spring's meal; a lesson of the autumn is clear of it, one of the spring and one of every week are not.
    expect(await codes({ start: '11:30', end: '12:30', from: '2026-08-17', to: '2026-12-18' })).toEqual([]);
    expect(await codes({ start: '11:30', end: '12:30', from: '2027-01-11', to: '2027-06-11' })).toEqual(['ON_LUNCH_SITTING']);
    expect(await codes({ start: '11:30', end: '12:30' })).toEqual(['ON_LUNCH_SITTING']);
    // And 10:30–11:15 is on the autumn's: the other way round.
    expect(await codes({ start: '10:30', end: '11:15', from: '2027-01-11', to: '2027-06-11' })).toEqual([]);
    expect(await codes({ start: '10:30', end: '11:15', from: '2026-08-17', to: '2026-12-18' })).toEqual(['ON_LUNCH_SITTING']);
  });

  it('says an exemption by what the lesson really breaks: a rule the file names and the lesson holds is saved on nothing (Undantag med flit, g467)', async () => {
    const { service } = world({ frames: [{ minGradeLevel: 7, maxGradeLevel: 9, dayOfWeek: null, startTime: time(8), endTime: time(15) }] });
    const plan = await preview(service, [base({ start: '14:30', end: '15:30', exempt: ['FRAME', 'LUNCH'] }), base({ day: 2, start: '09:00', end: '10:00', exempt: ['FRAME', 'LUNCH'] })]);
    expect(plan.rows.map((row) => [row.refusals.length, row.resolved?.exempt])).toEqual([[0, ['FRAME']], [0, []]]);
  });

  it('warns about a lesson outside the engine’s day and does not refuse it', async () => {
    const { service } = world();
    const plan = await preview(service, [base({ start: '07:30', end: '08:30' })]);
    expect(plan.canApply).toBe(true);
    expect(plan.warnings.map((w) => [w.code, w.params['ref']])).toEqual([['OUTSIDE_SOLVER_DAY', plan.rows[0]!.ref]]);
  });

  it('refuses the last lesson that leaves a class no lunch, and not the ones before it', async () => {
    const { service } = world({
      lunch: { lunchEnabled: true, lunchStartTime: time(11), lunchEndTime: time(13), lunchMinutes: 30 },
      lessons: [masterRow({ id: 'am', startTime: time(10), endTime: time(11, 45), dayOfWeek: 1, subjectId: 's-sv' })],
    });
    const plan = await preview(service, [
      base({ start: '12:10', end: '13:00', day: 1 }),
      base({ start: '10:00', end: '11:45', day: 1, subject: 'Svenska', teachers: [{ short: 'BLU', name: null, email: null, id: null }], room: 'A102' }),
    ]);
    // The school already has a 10:00 svenska, but with another room and teacher; the 12:10 lesson tips the lunch.
    expect(plan.rows.map((r) => [r.action, r.refusals.map((x) => x.code)])).toEqual([
      ['REFUSED', ['EXISTS_DIFFERENT']],
      ['REFUSED', ['NO_ROOM_FOR_LUNCH']],
    ]);
    expect(plan.rows[1]!.refusals[0]!.params).toMatchObject({ group: '7A', day: 1, start: '11:00', end: '13:00', minutes: 30 });
  });

  it('lets a lunch window with room for the lunch pass', async () => {
    const { service } = world({ lunch: { lunchEnabled: true, lunchStartTime: time(11), lunchEndTime: time(13), lunchMinutes: 30 } });
    const plan = await preview(service, [base({ start: '10:00', end: '11:30' }), base({ start: '12:00', end: '13:00' })]);
    expect(plan.rows.map((r) => r.action)).toEqual(['CREATE', 'CREATE']);
  });

  it('says a post that exists is left alone and what the lessons would have made it', async () => {
    const post = { id: 'q1', studentGroupId: 'g-7a', subjectId: 's-ma', teacherId: 't-blu', coTeacherId: null, lessonsPerWeek: 3, minutesPerLesson: 60, lessonLengths: [], recurrence: 'ALL_WEEKS', startDate: null, endDate: null, blockId: null };
    const { service } = world({ requirements: [post] });
    const plan = await preview(service, [base()]);
    expect(plan.requirements[0]).toMatchObject({ action: 'KEEP', existingId: 'q1' });
    expect(plan.warnings.map((w) => w.code)).toEqual(['REQ_DIFFERS_FROM_POST']);
  });

  it('makes a block for posts that agree, and none for posts that differ', async () => {
    const agree = await world().service.preview(
      { academicYearId: YEAR, format: 'TABLE_CSV', files: csv([base({ block: 'Språkval' }), base({ group: '7B', subject: 'Matematik', block: 'Språkval' })]) },
      user,
    );
    expect(agree.newBlocks).toEqual(['Språkval']);
    expect(agree.requirements.every((q) => q.block === 'Språkval')).toBe(true);

    const differ = await world().service.preview(
      { academicYearId: YEAR, format: 'TABLE_CSV', files: csv([base({ block: 'Språkval' }), base({ day: 2, block: 'Språkval' }), base({ group: '7B', block: 'Språkval' })]) },
      user,
    );
    expect(differ.newBlocks).toEqual([]);
    expect(differ.requirements.every((q) => q.block === null)).toBe(true);
    expect(differ.warnings.map((w) => w.code)).toContain('BLOCK_MEMBERS_DIFFER');

    // A block the school has: a new post joins it only when it matches a post already in it.
    const existingPost = { id: 'q1', studentGroupId: 'g-7b', subjectId: 's-sv', teacherId: null, coTeacherId: null, lessonsPerWeek: 2, minutesPerLesson: 60, lessonLengths: [], recurrence: 'ALL_WEEKS', startDate: null, endDate: null, blockId: 'b1' };
    const joins = await world({ requirements: [existingPost], blocks: [{ id: 'b1', name: 'Språkval' }] }).service.preview(
      { academicYearId: YEAR, format: 'TABLE_CSV', files: csv([base({ block: 'Språkval' }), base({ day: 2, block: 'Språkval' })]) },
      user,
    );
    expect(joins.newBlocks).toEqual([]);
    expect(joins.requirements.find((q) => q.subjectName === 'Matematik')!.block).toBe('Språkval');
    const refuses = await world({ requirements: [existingPost], blocks: [{ id: 'b1', name: 'Språkval' }] }).service.preview(
      { academicYearId: YEAR, format: 'TABLE_CSV', files: csv([base({ block: 'Språkval' })]) },
      user,
    );
    expect(refuses.requirements.find((q) => q.subjectName === 'Matematik')!.block).toBeNull();
  });

  it('is not blocked by notes, but is by a line it could not read', async () => {
    const { service } = world();
    const files = [{ name: 'schema.csv', bytes: Buffer.from('Klass/grupp;Ämne;Dag;Start;Slut\r\n7A;Matematik;Mån;08:10;09:10\r\n7A;Matematik;Mån;08:10;nonsense\r\n', 'utf8') }];
    const plan = await service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files }, user);
    expect(plan.unreadable.length).toBeGreaterThan(0);
    expect(plan.summary.unreadable).toBe(plan.unreadable.length);
    expect(plan.canApply).toBe(false);
  });

  it('cannot apply an empty file', async () => {
    const { service } = world();
    const plan = await service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files: csv([]) }, user);
    expect(plan.summary.rows).toBe(0);
    expect(plan.canApply).toBe(false);
  });

  it('says 400 for a format it does not know, a file it cannot read and a year it cannot find', async () => {
    const { service, tx } = world();
    await expect(service.preview({ academicYearId: YEAR, format: 'PDF' as never, files: csv([]) }, user)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.preview({ academicYearId: YEAR, format: 'TABLE_XLSX', files: [{ name: 'a.xlsx', bytes: Buffer.from('not a zip') }] }, user)).rejects.toMatchObject({
      response: { code: 'IMPORT_XLSX_UNREADABLE', params: { reason: 'UNREADABLE', rows: 20_000, columns: 64, chars: 32_767 } },
    });
    // A file the reader throws on: a zip that is none. The format is said in params, for the web's sentence.
    await expect(service.preview({ academicYearId: YEAR, format: 'UNTIS_GPU', files: [{ name: 'ut.zip', bytes: Buffer.from('PK\u0003\u0004 broken') }] }, user)).rejects.toMatchObject({
      response: { code: 'IMPORT_UNREADABLE', params: { format: 'UNTIS_GPU' } },
    });
    await expect(service.preview({ academicYearId: YEAR, format: 'UNTIS_GPU', files: [{ name: 'GPU005.TXT', bytes: Buffer.from('x') }] }, user)).rejects.toMatchObject({
      response: { code: 'IMPORT_UNTIS_NO_GPU001' },
    });
    await expect(service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files: [] }, user)).rejects.toMatchObject({ response: { code: 'IMPORT_FILE_COUNT' } });
    tx.academicYear.findUnique.mockResolvedValueOnce(null);
    await expect(preview(service, [base()])).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reads an xlsx upload as the page’s own export writes it', async () => {
    const { service } = world();
    const rows = lessonsToTable({ school: 'x', year: { name: 'y', start: '2026-08-17', end: '2027-06-11' }, lessons: [base()], groups: [], subjects: [], rooms: [], teachers: [] });
    const plan = await service.preview({ academicYearId: YEAR, format: 'TABLE_XLSX', files: [{ name: 'schema.xlsx', bytes: writeXlsx(rows, { sheetName: 'Schema' }) }] }, user);
    expect(plan.summary.create).toBe(1);
  });
});

describe('ScheduleExchangeService.preview, a teacher who has left (M2 of the review)', () => {
  const OGA = [{ short: 'OGA', name: null, email: null, id: null }];

  it('says "finns redan" to a lesson the school has with a teacher who has since left, and warns beside it', async () => {
    const { service, masterLessons } = world({ lessons: [masterRow({ teacherId: 't-oga' })] });
    const plan = await preview(service, [base({ teachers: OGA })]);
    expect(plan.rows.map((r) => [r.action, r.refusals.map((x) => x.code)])).toEqual([['UNCHANGED', []]]);
    expect(plan.canApply).toBe(true);
    expect(plan.warnings.map((w) => [w.code, w.params['teacher']])).toEqual([['TEACHER_NO_LONGER_ACTIVE', 'Olle Gammal']]);
    expect(masterLessons.findConflicts).not.toHaveBeenCalled();
  });

  it('still refuses a NEW lesson with that teacher, by name, before the clash scan', async () => {
    const { service, masterLessons } = world();
    const plan = await preview(service, [base({ teachers: OGA })]);
    expect(plan.rows[0]!.refusals.map((x) => [x.code, x.params['key']])).toEqual([['TEACHER_INACTIVE', 'OGA']]);
    expect(plan.rows[0]!.refusals[0]!.detail).toBe('Läraren Olle Gammal är inte aktiv.');
    expect(plan.canApply).toBe(false);
    expect(masterLessons.findConflicts).not.toHaveBeenCalled();
  });

  it('lists the teacher beside the row’s other reasons', async () => {
    const { service } = world();
    const plan = await preview(service, [base({ teachers: OGA, room: 'Aulan' })]);
    expect(plan.rows[0]!.refusals.map((x) => x.code).sort()).toEqual(['TEACHER_INACTIVE', 'UNKNOWN_ROOM']);
  });

  it('does not let a changed lesson with such a teacher pass: it is still the school’s own and refused as different', async () => {
    const { service } = world({ lessons: [masterRow({ teacherId: 't-oga' })] });
    const plan = await preview(service, [base({ teachers: OGA, room: 'A102' })]);
    expect(plan.rows[0]!.refusals.map((x) => x.code)).toEqual(['EXISTS_DIFFERENT']);
  });
});

describe('ScheduleExchangeService.preview, what is written as the file says it (M4 and H1 of the review)', () => {
  it('refuses a block name longer than the database allows, by row and without quoting it', async () => {
    const { service } = world();
    const plan = await preview(service, [base({ block: 'x'.repeat(81) })]);
    expect(plan.rows[0]!.refusals.map((x) => x.code)).toEqual(['BAD_BLOCK_NAME']);
    expect(plan.rows[0]!.refusals[0]!.detail).not.toContain('xxxx');
    expect(plan.canApply).toBe(false);
  });

  it('refuses a block name with a line break or another control character, which would be stored and listed as it is', async () => {
    const { service } = world();
    for (const block of ['Språk\nval', 'Språk\tval', 'Språk\u0000val', 'Språk\u0085val']) {
      const plan = await preview(service, [base({ block })]);
      expect({ block, codes: plan.rows[0]!.refusals.map((x) => x.code) }).toEqual({ block, codes: ['BAD_BLOCK_NAME'] });
    }
    // An ordinary name, åäö and spaces inside included, is fine.
    expect((await preview(service, [base({ block: 'Språkval åk 7' })])).canApply).toBe(true);
  });

  it('takes a block of exactly 80 characters, counted as the database counts them', async () => {
    const { service } = world();
    expect((await preview(service, [base({ block: 'å'.repeat(80) })])).canApply).toBe(true);
    expect((await preview(service, [base({ block: 'å'.repeat(81) })])).canApply).toBe(false);
  });

  it('refuses a block named like a personnummer, whichever reader let it through', async () => {
    const { service } = world();
    const spy = jest.spyOn(exchangeFiles, 'readUpload').mockReturnValue({ lessons: [base({ block: 'Klass 19800101-1234' })], problems: [], notes: [] });
    try {
      const plan = await preview(service, []);
      expect(plan.rows[0]!.refusals.map((x) => x.code)).toEqual(['BAD_BLOCK_NAME']);
      expect(JSON.stringify(plan)).not.toContain('1234');
    } finally {
      spy.mockRestore();
    }
  });

  it('answers with no personnummer in it, whatever a reader let through (the last door)', async () => {
    const { service } = world();
    const spy = jest.spyOn(exchangeFiles, 'readUpload').mockReturnValue({
      lessons: [base({ group: '9Z 19800101-1234', ref: 'rad 3 800101-1234' })],
      problems: [{ ref: 'rad 9', code: 'X', message: 'Läraren 8001011234 finns inte' }],
      notes: ['Kolumnen 198001011234 lästes inte'],
    });
    try {
      const plan = await preview(service, []);
      expect(JSON.stringify(plan)).not.toMatch(/1234/);
      expect(plan.unreadable[0]!.message).toBe('Läraren [personnummer] finns inte');
      expect(plan.notes).toEqual(['Kolumnen [personnummer] lästes inte']);
    } finally {
      spy.mockRestore();
    }
  });

  it('hands back a fingerprint and ids exactly as they are made, however their digits fall (M1 of the second review)', async () => {
    // A fingerprint is 32 hexadecimal digits, and one in 300 holds ten to twelve digits in a row that read
    // as a date: the last door rewrote such a one, and the apply then refused its own preview (400).
    const { service } = world({ lessons: [masterRow()] });
    const seen = new Set<string>();
    let flagged = 0;
    for (let i = 0; i < 3_000; i += 1) {
      const start = 480 + (i % 60) * 5;
      const hh = String(Math.floor(start / 60)).padStart(2, '0');
      const mm = String(start % 60).padStart(2, '0');
      const end = start + 5 + Math.floor(i / 60) * 5;
      const plan = await preview(service, [base({ day: (i % 5) + 1, start: `${hh}:${mm}`, end: `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}` })]);
      expect(plan.fingerprint).toMatch(/^[0-9a-f]{32}$/);
      seen.add(plan.fingerprint);
      if (hasPersonalNumber(plan.fingerprint)) flagged += 1;
      for (const row of plan.rows) {
        if (row.existingId) expect(row.existingId).toMatch(/^[0-9a-f-]{1,36}$/);
      }
    }
    expect(seen.size).toBeGreaterThan(2_000);
    // The premise: some of these fingerprints do read as a number to the filter, and came back untouched.
    expect(flagged).toBeGreaterThan(0);
  });

  it('does not echo a personnummer in the message of a file that cannot be read at all', async () => {
    const { service } = world();
    const spy = jest.spyOn(exchangeFiles, 'readUpload').mockImplementation(() => {
      throw new Error('trasig fil 19800101-1234');
    });
    try {
      const attempt = preview(service, []);
      await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
      await expect(attempt).rejects.not.toThrow(/1234/);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('ScheduleExchangeService.apply', () => {
  async function applied(lessons: ExchangeLesson[], over: Parameters<typeof world>[0] = {}, mode: 'DIRECT' | 'DRAFT' = 'DIRECT') {
    (enterGrundschemaWrite as jest.Mock).mockResolvedValue(mode);
    const w = world(over);
    const files = csv(lessons);
    const plan = await w.service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files }, user);
    return { ...w, files, plan };
  }

  it('writes the locked lessons, their extra groups, the posts, the blocks and the change log, in one transaction', async () => {
    const { service, tx, files, plan, realtime, prisma } = await applied([
      base({ block: 'Språkval', extraGroups: ['7B'] }),
      base({ day: 3, block: 'Språkval', extraGroups: ['7B'] }),
    ]);
    const result = await service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
    expect(result).toMatchObject({ created: 2, requirementsCreated: 1, blocksCreated: 1, unchanged: 0 });
    const data = (tx.masterLesson.createMany.mock.calls[0]![0] as { data: Record<string, unknown>[] }).data;
    expect(data).toHaveLength(2);
    expect(data[0]).toMatchObject({ schoolId: SCHOOL, academicYearId: YEAR, studentGroupId: 'g-7a', subjectId: 's-ma', teacherId: 't-abe', roomId: 'r-101', dayOfWeek: 1, isLocked: true, isGenerated: false, recurrence: 'ALL_WEEKS' });
    expect((data[0]!['startTime'] as Date).toISOString()).toBe('1970-01-01T08:10:00.000Z');
    const extras = (tx.masterLessonGroup.createMany.mock.calls[0]![0] as { data: { masterLessonId: string; studentGroupId: string }[] }).data;
    expect(extras.map((e) => e.studentGroupId)).toEqual(['g-7b', 'g-7b']);
    expect(extras.map((e) => e.masterLessonId)).toEqual(data.map((d) => d['id']));
    const logs = (tx.scheduleChangeLog.createMany.mock.calls[0]![0] as { data: { action: string; actorId: string; masterLessonId: string; after: Record<string, unknown> }[] }).data;
    expect(logs.map((l) => [l.action, l.actorId, l.after['isLocked'], l.after['source']])).toEqual([['CREATE', 'u-admin', true, 'schedule-exchange'], ['CREATE', 'u-admin', true, 'schedule-exchange']]);
    expect(tx.teachingBlock.create).toHaveBeenCalledWith({ data: { schoolId: SCHOOL, academicYearId: YEAR, name: 'Språkval' }, select: { id: true, name: true } });
    expect(tx.teachingRequirement.create).toHaveBeenCalledTimes(1);
    expect(tx.teachingRequirement.create.mock.calls[0]![0]).toMatchObject({
      data: { studentGroupId: 'g-7a', subjectId: 's-ma', lessonsPerWeek: 2, minutesPerLesson: 60, teacherId: 't-abe', recurrence: 'ALL_WEEKS', blockId: 'b-Språkval' },
    });
    expect(enterGrundschemaWrite).toHaveBeenCalledWith(tx, SCHOOL);
    expect(prisma.withRls).toHaveBeenLastCalledWith(user, expect.any(Function), { timeoutMs: 120_000 });
    expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL);
  });

  it('writes the posts that join no block in one statement, and a block’s posts one at a time', async () => {
    const { service, tx, files, plan } = await applied([
      base(),
      base({ group: '7B', day: 2, block: 'Språkval' }),
      base({ group: '7B', subject: 'Svenska', day: 3, block: 'Språkval' }),
    ]);
    const result = await service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
    expect(result.requirementsCreated).toBe(3);
    const loose = (tx.teachingRequirement.createMany.mock.calls[0]![0] as { data: Array<{ studentGroupId: string; blockId: string | null }> }).data;
    expect(loose.map((q) => [q.studentGroupId, q.blockId])).toEqual([['g-7a', null]]);
    expect(tx.teachingRequirement.create).toHaveBeenCalledTimes(2);
    expect(tx.teachingRequirement.create.mock.calls.map((c) => (c[0] as { data: { blockId: string } }).data.blockId)).toEqual(['b-Språkval', 'b-Språkval']);
  });

  it('writes a whole school’s posts, lessons and change log in pieces of 250 rows (docs/DEPLOYMENT.md §5.5), every row once', async () => {
    (enterGrundschemaWrite as jest.Mock).mockResolvedValue('DIRECT');
    const classes = Array.from({ length: 130 }, (_, n) => `K${n}`);
    const w = world();
    w.tx.studentGroup.findMany.mockResolvedValue(classes.map((name, n) => ({ id: `g-${n}`, name, kind: 'CLASS', gradeLevel: 7, halfOfId: null })));
    const files = csv(classes.flatMap((group) => [base({ group }), base({ group, subject: 'Svenska', day: 2 })]));
    const plan = await w.service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files }, user);

    const result = await w.service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);

    expect(result).toMatchObject({ created: 260, requirementsCreated: 260 });
    for (const write of [w.tx.teachingRequirement.createMany, w.tx.masterLesson.createMany, w.tx.scheduleChangeLog.createMany]) {
      const pieces = write.mock.calls.map((call) => (call[0] as { data: unknown[] }).data);
      expect(pieces.map((piece) => piece.length)).toEqual([250, 10]);
      expect(new Set(pieces.flat().map((row) => JSON.stringify(row))).size).toBe(260);
    }
  });

  it('does not ask for a statement of posts when every post is the school’s already', async () => {
    const post = { id: 'q1', studentGroupId: 'g-7a', subjectId: 's-ma', teacherId: 't-abe', coTeacherId: null, lessonsPerWeek: 1, minutesPerLesson: 60, lessonLengths: [], recurrence: 'ALL_WEEKS', startDate: null, endDate: null, blockId: null };
    const { service, tx, files, plan } = await applied([base(), base({ day: 3 })], { lessons: [masterRow()], requirements: [post] });
    await service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
    expect(tx.teachingRequirement.createMany).not.toHaveBeenCalled();
  });

  it('tells the staff room only that a draft changed, in a school that publishes through one', async () => {
    const { service, files, plan, realtime } = await applied([base()], {}, 'DRAFT');
    await service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
    expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL, { draft: true });
  });

  it('writes a split post with its lengths, weeks and period, and joins an existing block', async () => {
    const { service, tx, files, plan } = await applied(
      [base({ weeks: 'ODD', from: '2026-08-17', to: '2026-12-18', block: 'Språkval' }), base({ weeks: 'ODD', from: '2026-08-17', to: '2026-12-18', day: 2, start: '08:10', end: '08:50', block: 'Språkval' })],
      { blocks: [{ id: 'b1', name: 'Språkval' }] },
    );
    await service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
    expect(tx.teachingBlock.create).not.toHaveBeenCalled();
    expect(tx.teachingRequirement.create.mock.calls[0]![0]).toMatchObject({
      data: { lessonsPerWeek: 2, minutesPerLesson: 60, lessonLengths: [60, 40], recurrence: 'ODD_WEEKS', blockId: 'b1' },
    });
    expect((tx.teachingRequirement.create.mock.calls[0]![0] as { data: { startDate: Date } }).data.startDate.toISOString()).toBe('2026-08-17T00:00:00.000Z');
  });

  it('writes nothing, and does not tell the staff room, when the lessons are all there already', async () => {
    const { service, tx, files, plan, realtime } = await applied([base()], { lessons: [masterRow()] });
    const result = await service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
    expect(result).toMatchObject({ created: 0, unchanged: 1 });
    expect(tx.masterLesson.createMany).not.toHaveBeenCalled();
    expect(tx.masterLessonGroup.createMany).not.toHaveBeenCalled();
    expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
  });

  it('refuses with 409 IMPORT_PLAN_CHANGED when the plan is not the one previewed, writing nothing', async () => {
    const { service, tx, files } = await applied([base()]);
    const attempt = service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: '0'.repeat(32) }, user);
    await expect(attempt).rejects.toBeInstanceOf(ConflictException);
    await expect(attempt).rejects.toMatchObject({ response: { code: IMPORT_PLAN_CHANGED } });
    expect(tx.masterLesson.createMany).not.toHaveBeenCalled();
  });

  it('refuses with 409 TEACHER_HANDOVER_ACTIVE while a handover of the year is going, writing nothing', async () => {
    const { service, tx, files, plan } = await applied([base()]);
    tx.teacherHandover.count.mockResolvedValue(1);
    const attempt = service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
    await expect(attempt).rejects.toMatchObject({ response: { code: 'TEACHER_HANDOVER_ACTIVE' } });
    expect(tx.masterLesson.createMany).not.toHaveBeenCalled();
    expect(tx.teachingRequirement.create).not.toHaveBeenCalled();
  });

  it('refuses with 409 IMPORT_HAS_REFUSALS while any row is refused, writing nothing at all', async () => {
    const { service, tx, files, plan } = await applied([base(), base({ group: '9Z', day: 2 })]);
    const attempt = service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
    await expect(attempt).rejects.toMatchObject({ response: { code: IMPORT_HAS_REFUSALS, refused: 1, unreadable: 0 } });
    expect(tx.masterLesson.createMany).not.toHaveBeenCalled();
    expect(tx.teachingRequirement.create).not.toHaveBeenCalled();
    expect(tx.teachingBlock.create).not.toHaveBeenCalled();
  });

  describe('the year’s regeneration lock (H5 and M3 of the reviews)', () => {
    it('takes the exclusive lock after the publication lock and before it reads anything', async () => {
      const { service, tx, files, plan } = await applied([base()]);
      const order: string[] = [];
      (enterGrundschemaWrite as jest.Mock).mockImplementationOnce(async () => {
        order.push('publication lock');
        return 'DIRECT';
      });
      (lockYearForRegeneration as jest.Mock).mockImplementationOnce(async () => void order.push('regeneration lock'));
      tx.academicYear.findUnique.mockImplementation(async () => {
        order.push('read');
        return { id: YEAR, schoolId: SCHOOL, name: '2026/2027', startDate: date('2026-08-17'), endDate: date('2027-06-11'), isActive: true, predecessorId: null, gradeNumbering: 'NIOARIG', school: { name: 'x' } };
      });
      await service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
      expect(order.slice(0, 3)).toEqual(['publication lock', 'regeneration lock', 'read']);
      expect(lockYearForRegeneration).toHaveBeenLastCalledWith(tx, YEAR);
    });

    it('is the only year lock it takes: no shared lock that the exclusive one would have to wait out', async () => {
      const { service, tx, files, plan } = await applied([base()]);
      await service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
      // Nothing of its own: the lock is the regeneration lock's, and no advisory key is taken here.
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    });

    it('answers 409 SCHEDULE_BUSY, writing nothing, when a rewrite or another import holds the year for five seconds', async () => {
      const { service, tx, files, plan } = await applied([base()]);
      (lockYearForRegeneration as jest.Mock).mockRejectedValueOnce(scheduleBusy());
      const attempt = service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toMatchObject({ response: { code: 'SCHEDULE_BUSY' } });
      expect(tx.masterLesson.createMany).not.toHaveBeenCalled();
    });

    it('lets any other failure of the lock through as it is', async () => {
      const { service, files, plan } = await applied([base()]);
      (lockYearForRegeneration as jest.Mock).mockRejectedValueOnce(new Error('connection reset'));
      await expect(service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user)).rejects.toThrow('connection reset');
    });

    it('lets the second of two applies of one file find the lessons the first wrote, and answer IMPORT_PLAN_CHANGED', async () => {
      // The first apply's lessons are committed by the time the second gets the lock: it plans again and sees them.
      const first = await applied([base()]);
      const second = world({ lessons: [masterRow()] });
      const attempt = second.service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files: first.files, fingerprint: first.plan.fingerprint }, user);
      await expect(attempt).rejects.toMatchObject({ response: { code: IMPORT_PLAN_CHANGED } });
      expect(second.tx.masterLesson.createMany).not.toHaveBeenCalled();
    });
  });
});

describe('ScheduleExchangeService.export and summary', () => {
  const rows = [
    masterRow(),
    masterRow({ id: 'm2', dayOfWeek: 2, teacherId: 't-nosig', coTeacherId: 't-blu', extraGroups: [{ studentGroupId: 'g-7b' }], recurrence: 'ODD_WEEKS', startDate: date('2026-08-17'), endDate: date('2026-12-18'), roomId: null }),
  ];

  it('writes the grundschema as a CSV and records that it read the teachers', async () => {
    const { service, tx } = world({ lessons: rows });
    const file = await service.export(YEAR, 'TABLE_CSV', user);
    expect(file.filename).toBe('rastra-schema-2026-2027.csv');
    expect(file.contentType).toContain('text/csv');
    const text = file.body.toString('utf8');
    expect(text).toContain('Matematik');
    expect(text).toContain('ABE');
    expect(recordRead).toHaveBeenCalledWith(tx, 'PEOPLE', new Set(['t-abe', 't-nosig', 't-blu']), 'WEB');
    // Parked lessons are left out at the source.
    expect((tx.masterLesson.findMany.mock.calls[0]![0] as { where: Record<string, unknown> }).where).toEqual({ academicYearId: YEAR, isParked: false });
  });

  it('records every teacher the FILE names, also a signed one with no lesson yet (M1 of the review)', async () => {
    const { service, tx } = world({ lessons: [masterRow()] });
    await service.export(YEAR, 'ASC_XML', user);
    // t-abe teaches; t-blu and t-oga are signed and active-or-named: the file lists them with name and e-mail.
    const logged = (recordRead as jest.Mock).mock.calls.at(-1)![2] as Set<string>;
    expect(logged.has('t-abe')).toBe(true);
    expect(logged.has('t-blu')).toBe(true);
    expect(recordRead).toHaveBeenLastCalledWith(tx, 'PEOPLE', expect.any(Set), 'WEB');
  });

  it('records no teacher in an export that names none', async () => {
    const w = world({ lessons: [] });
    w.tx.user.findMany.mockResolvedValue([{ id: 't-x', firstName: 'X', lastName: 'Y', email: 'x@skolan.example', isActive: true }]);
    w.tx.teacherEmployment.findMany.mockResolvedValue([]);
    await w.service.export(YEAR, 'TABLE_CSV', user);
    expect(recordRead).toHaveBeenLastCalledWith(w.tx, 'PEOPLE', new Set(), 'WEB');
  });

  describe('a lesson held by a user who is neither a teacher nor an administrator by role', () => {
    const staff = [
      { id: 't-abe', firstName: 'Anna', lastName: 'Berg', email: 'anna@skolan.example', isActive: true },
      { id: 't-blu', firstName: 'Bo', lastName: 'Lund', email: 'bo@skolan.example', isActive: true },
      { id: 't-nosig', firstName: 'Nina', lastName: 'Utan', email: 'nina@skolan.example', isActive: true },
      { id: 't-oga', firstName: 'Olle', lastName: 'Gammal', email: 'olle@skolan.example', isActive: false },
    ];
    const holder = { id: 'h-1', firstName: 'Gun', lastName: 'Vårdnads', email: 'gun@skolan.example', isActive: true };
    /** A school whose second lesson has the holder as its co-teacher; the staff query answers staff, the query by id answers the holder. */
    const withHolder = () => {
      const w = world({ lessons: [masterRow(), masterRow({ id: 'm2', dayOfWeek: 2, coTeacherId: 'h-1' })] });
      w.tx.user.findMany.mockImplementation(async (args?: { where?: { id?: unknown } }) => (args?.where?.id ? [holder] : staff));
      return w;
    };

    it('is read by id and named in the file, since the lesson is theirs', async () => {
      const w = withHolder();
      const file = await w.service.export(YEAR, 'TABLE_CSV', user);
      // The line that reads them: without it the file names a nameless id, and nothing else in the suite notices.
      expect(w.tx.user.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['h-1'] } } }));
      expect(file.body.toString('utf8')).toContain('gun@skolan.example');
      expect(file.notes).toEqual([]);
      expect(w.tx.personProtection.findMany).toHaveBeenCalledTimes(1);
      expect((recordRead as jest.Mock).mock.calls.at(-1)![2].has('h-1')).toBe(true);
    });

    it('is left out of every file when they have a protected identity, the lesson stays without a teacher, and the file says so', async () => {
      const w = withHolder();
      w.tx.personProtection.findMany.mockResolvedValue([{ userId: 'h-1' }]);
      // A signed holder would be listed in the directory of teachers even with no lesson named: the mark keeps them out of that too.
      w.tx.teacherEmployment.findMany.mockResolvedValue([{ userId: 't-abe', signature: 'ABE' }, { userId: 'h-1', signature: 'GUV' }]);
      for (const format of ['TABLE_CSV', 'TABLE_XLSX', 'UNTIS_GPU', 'ASC_XML'] as const) {
        const file = await w.service.export(YEAR, format, user);
        const everything = format === 'UNTIS_GPU' || format === 'TABLE_XLSX' ? readZipText(file.body) : file.body.toString('utf8');
        for (const secret of ['h-1', 'gun@skolan.example', 'Vårdnads', 'GUV']) expect(everything).not.toContain(secret);
        expect(everything).toContain('Matematik');
        expect(file.notes).toContain('1 lektion hålls av en person med skyddad identitet som inte är lärare eller administratör. Personen nämns inte i filen och lektionen står utan lärare.');
      }
      expect((recordRead as jest.Mock).mock.calls.at(-1)![2].has('h-1')).toBe(false);
    });
  });

  it('writes every format, and refuses one it does not know', async () => {
    const { service } = world({ lessons: rows });
    expect((await service.export(YEAR, 'TABLE_XLSX', user)).filename).toBe('rastra-schema-2026-2027.xlsx');
    expect((await service.export(YEAR, 'UNTIS_GPU', user)).filename).toBe('rastra-schema-2026-2027-untis.zip');
    expect((await service.export(YEAR, 'ASC_XML', user)).filename).toBe('rastra-schema-2026-2027-asc.xml');
    await expect(service.export(YEAR, 'PDF' as never, user)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('counts lessons, the ones on the tray and the teachers who have no signature', async () => {
    const { service } = world({ lessons: rows });
    (publishModeOf as jest.Mock).mockResolvedValue('DRAFT');
    const w = world({ lessons: rows });
    w.tx.masterLesson.findMany.mockResolvedValue([{ teacherId: 't-abe', coTeacherId: null }, { teacherId: 't-nosig', coTeacherId: 't-blu' }]);
    const summary = await w.service.summary(YEAR, user);
    expect(summary).toEqual({ academicYearId: YEAR, yearName: '2026/2027', publishMode: 'DRAFT', lessons: 3, parked: 1, teachers: 3, teachersWithoutSignature: 1 });
    void service;
  });
});

describe('documentOf', () => {
  it('gives a teacher with no signature a short name from the name, and a number when it is taken', () => {
    const ctx = {
      year: { id: YEAR, name: '2026/2027', start: '2026-08-17', end: '2027-06-11', numbering: 'NIOARIG' },
      groups: [{ id: 'g1', name: '7A', kind: 'CLASS', gradeLevel: 7, halfOfId: null }, { id: 'g2', name: '7A-1', kind: 'TEACHING_GROUP', gradeLevel: 7, halfOfId: 'g1' }],
      subjects: [{ id: 's1', name: 'Matematik', code: 'MA' }],
      rooms: [],
      teachers: [
        { id: 't1', firstName: 'Anna', lastName: 'Berg', email: 'a@x.example', signature: null, isActive: true },
        { id: 't2', firstName: 'Anneli', lastName: 'Bergman', email: 'b@x.example', signature: null, isActive: true },
        { id: 't3', firstName: 'Cia', lastName: 'Dal', email: 'c@x.example', signature: 'ANBE', isActive: true },
        { id: 't4', firstName: 'Ej', lastName: 'Aktiv', email: 'd@x.example', signature: 'EJA', isActive: false },
      ],
      existing: [
        { id: 'm1', groupId: 'g2', subjectId: 's1', teacherId: 't1', coTeacherId: 't2', roomId: null, day: 1, startMin: 490, endMin: 550, weeks: 'EVEN', from: null, to: null, extraGroupIds: ['g1'], isLocked: true, isGenerated: false },
        { id: 'm2', groupId: 'g1', subjectId: 's1', teacherId: 't3', coTeacherId: null, roomId: null, day: 2, startMin: 490, endMin: 550, weeks: 'ALL', from: null, to: null, extraGroupIds: [], isLocked: true, isGenerated: false },
      ],
      frames: [], rasts: [], lunch: null, servings: [], sittings: [],
      requirements: [{ id: 'q1', groupId: 'g2', subjectId: 's1', teacherId: null, coTeacherId: null, lessonsPerWeek: 1, minutesPerLesson: 60, lessonLengths: [], recurrence: 'EVEN', from: null, to: null, blockId: 'b1' }],
      blocks: [{ id: 'b1', name: 'Språkval' }],
      spans: new Map(),
    } as unknown as PlanContext;
    const doc = documentOf('Skolan', ctx, new Map([['b1', { id: 'b1', name: 'Språkval' }]]));
    expect(doc.lessons[0]).toMatchObject({ group: '7A-1', extraGroups: ['7A'], weeks: 'EVEN', block: 'Språkval', start: '08:10', end: '09:10' });
    // ANBE is a real signature, so the made-up one for Anna Berg steps over it.
    expect(doc.lessons[0]!.teachers.map((t) => t.short)).toEqual(['ANBE2', 'ANBE3']);
    expect(doc.lessons[1]!.teachers.map((t) => t.short)).toEqual(['ANBE']);
    expect(doc.lessons[1]!.block).toBeNull();
    expect(doc.groups).toEqual([{ name: '7A', kind: 'CLASS', gradeLevel: 7, halfOf: null }, { name: '7A-1', kind: 'TEACHING_GROUP', gradeLevel: 7, halfOf: '7A' }]);
    // A teacher who is inactive and teaches nothing is left out of the directory.
    expect(doc.teachers.map((t) => t.short)).toEqual(['ANBE2', 'ANBE3', 'ANBE']);
    expect(indexContext(ctx).groupsById.size).toBe(2);
  });

  it('names a user who holds a lesson without being a teacher by role, and a holder it cannot read by id alone, instead of failing', () => {
    const ctx = {
      year: { id: YEAR, name: '2026/2027', start: '2026-08-17', end: '2027-06-11', numbering: 'NIOARIG' },
      groups: [{ id: 'g1', name: '7A', kind: 'CLASS', gradeLevel: 7, halfOfId: null }],
      subjects: [{ id: 's1', name: 'Matematik', code: 'MA' }],
      rooms: [],
      teachers: [{ id: 't1', firstName: 'Anna', lastName: 'Berg', email: 'a@x.example', signature: 'ANBE', isActive: true }],
      holders: [{ id: 'h1', firstName: 'Gun', lastName: 'Vårdnads', email: 'g@x.example', signature: null, isActive: true }],
      existing: [
        { id: 'm1', groupId: 'g1', subjectId: 's1', teacherId: 't1', coTeacherId: 'h1', roomId: null, day: 1, startMin: 490, endMin: 550, weeks: 'ALL', from: null, to: null, extraGroupIds: [], isLocked: true, isGenerated: false },
        { id: 'm2', groupId: 'g1', subjectId: 's1', teacherId: 'gone', coTeacherId: null, roomId: null, day: 2, startMin: 490, endMin: 550, weeks: 'ALL', from: null, to: null, extraGroupIds: [], isLocked: true, isGenerated: false },
      ],
      frames: [], rasts: [], lunch: null, servings: [], sittings: [], requirements: [], blocks: [], spans: new Map(),
    } as unknown as PlanContext;
    const doc = documentOf('Skolan', ctx, new Map());
    expect(doc.lessons[0]!.teachers.map((t) => [t.short, t.name, t.email])).toEqual([['ANBE', 'Anna Berg', 'a@x.example'], ['GUVÅ', 'Gun Vårdnads', 'g@x.example']]);
    expect(doc.lessons[1]!.teachers.map((t) => [t.id, t.name])).toEqual([['gone', '']]);
    // The directory names the holder it could read, since the lesson is in the file; the import's index of teachers is untouched.
    expect(doc.teachers.map((t) => t.id)).toEqual(['t1', 'h1']);
    expect(indexContext(ctx).teachersById.has('h1')).toBe(false);
  });
});

// The 5 s lock_timeout of the year's lock holds to the COMMIT, where the rule against a double booking takes the year's lesson lock (ML409): the error is the transaction's, thrown by withRls after the body
// has returned, and no catch inside the body sees it (g675 I-3, U18). Held against the database by the probe of this service.
describe('ScheduleExchangeService.apply (a file read in), a lock that is not given before the COMMIT', () => {
  const lockTimeout = () =>
    new Prisma.PrismaClientKnownRequestError('canceling statement due to lock timeout', { code: 'P2010', clientVersion: 'test', meta: { driverAdapterError: { cause: { originalCode: '55P03' } } } });
  const failing = (error: unknown) => ({ withRls: jest.fn(async () => { throw error; }) }) as never;

  it('is 409 SCHEDULE_BUSY, not a 500, and another failure goes on as it is', async () => {
    const busy = new ScheduleExchangeService(failing(lockTimeout()), {} as never, {} as never);
    await expect(busy.apply({ academicYearId: 'y', format: 'TABLE_CSV', files: [], fingerprint: 'f' }, testUser())).rejects.toMatchObject({ status: 409, response: { code: 'SCHEDULE_BUSY', params: { by: 'OTHER' } } });
    const broken = new Error('connection terminated');
    const other = new ScheduleExchangeService(failing(broken), {} as never, {} as never);
    await expect(other.apply({ academicYearId: 'y', format: 'TABLE_CSV', files: [], fingerprint: 'f' }, testUser())).rejects.toBe(broken);
  });
});

/*
 * K3b (skiva 12, 2026-12-14): vad tjänsten SÄGER och räknar ut, där de andra proven bara såg koden. Nattens mutationsjobb lät 314 mutanter i den här filen överleva, och de flesta
 * var en mening som ingen läste (en refusals text, ett filnamns längd), en andra lärare som tappades ur en fråga, eller ett datum som blev tomt. En kod som är rätt med en tom mening
 * är ett fel för den som läser raden i förhandsvisningen. Provens namn börjar med K3b så att `-t K3b` kör dem ensamma.
 */
describe('K3b: the sentences of a plan', () => {
  const BLU = [{ short: 'BLU', name: null, email: null, id: null }];

  it('K3b says what a lesson clashes with, in a sentence for each kind, and an unavailable time without "already"', async () => {
    const { service, masterLessons } = world({ lessons: [masterRow({ id: 'm9', dayOfWeek: 2, subjectId: 's-sv' })] });
    masterLessons.findConflicts
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { kind: 'TEACHER', message: 't', masterLessonId: 'm9' },
        { kind: 'ROOM', message: 'r', masterLessonId: 'import:0' },
        { kind: 'GROUP', message: 'g' },
        { kind: 'AVAILABILITY', message: 'a' },
        { kind: 'DAY', message: 'd' },
      ]);

    const plan = await preview(service, [base(), base({ day: 2, room: 'A102', ref: 'x' })]);

    const refusals = plan.rows[1]!.refusals;
    expect(refusals.map((r) => r.detail)).toEqual([
      'Läraren är redan upptagen: Svenska för 7A tis 08:10 (t)',
      `Salen är redan upptagen: ${plan.rows[0]!.ref} (r)`,
      'Klassen eller gruppen är redan upptagen: en regel (g)',
      'En upptagen tid (a)',
      'Skoldagens kant är redan upptagen: en regel (d)',
    ]);
    // The day's edge is told as an availability, the same code.
    expect(refusals.map((r) => r.code)).toEqual(['CLASH_TEACHER', 'CLASH_ROOM', 'CLASH_GROUP', 'CLASH_AVAILABILITY', 'CLASH_AVAILABILITY']);
    expect(refusals.map((r) => r.params['kind'])).toEqual(['TEACHER', 'ROOM', 'GROUP', 'AVAILABILITY', 'DAY']);
  });

  it('K3b names a lesson of the school whose subject or class the year no longer has with a question mark, not with nothing', async () => {
    const { service, masterLessons } = world({
      lessons: [masterRow({ id: 'm8', subjectId: 's-gone', studentGroupId: 'g-gone', dayOfWeek: 3 }), masterRow({ id: 'm7', subjectId: 's-gone2', dayOfWeek: 4 })],
    });
    masterLessons.findConflicts.mockResolvedValue([{ kind: 'TEACHER', message: 'x', masterLessonId: 'm8' }]);

    const plan = await preview(service, [base({ day: 5 })]);

    expect(plan.rows[0]!.refusals[0]!.params['with']).toBe('? för ? ons 08:10');
    masterLessons.findConflicts.mockResolvedValue([{ kind: 'TEACHER', message: 'x', masterLessonId: 'm7' }]);
    const again = await preview(service, [base({ day: 5 })]);
    expect(again.rows[0]!.refusals[0]!.params['with']).toBe('? för 7A tors 08:10');
  });

  it('K3b tells a lesson that differs from the school’s own in one sentence, what differs joined by commas, and why nothing is changed', async () => {
    const { service } = world({ lessons: [masterRow()] });

    const plan = await preview(service, [base({ room: 'A102', teachers: BLU })]);

    const row = plan.rows[0]!;
    expect(row.changes.length).toBeGreaterThanOrEqual(2);
    expect(row.refusals[0]!.params['changes']).toBe(row.changes.join(', '));
    expect(row.refusals[0]!.detail).toBe(
      `Skolan har redan Matematik för 7A mån 08:10, men med annan ${row.changes.join(', ')}. Importen ändrar inga befintliga lektioner: ta bort eller ändra lektionen i schemat först.`,
    );
  });

  it('K3b says in a sentence that a lesson repeats an earlier row, naming the row', async () => {
    const { service } = world();

    const plan = await preview(service, [base({ ref: 'a1' }), base({ ref: 'a2' })]);

    expect(plan.rows[1]!.refusals[0]!.detail).toBe(`Samma lektion står redan på ${plan.rows[0]!.ref}.`);
  });

  it('K3b says beside a lesson the school has that its teacher has left, and that the lesson is left as it is', async () => {
    const { service } = world({ lessons: [masterRow({ teacherId: 't-oga' })] });

    const plan = await preview(service, [base({ teachers: [{ short: 'OGA', name: null, email: null, id: null }] })]);

    expect(plan.warnings.map((w) => w.detail)).toEqual(['Läraren Olle Gammal är inte längre aktiv men har kvar Matematik för 7A mån 08:10. Lektionen lämnas som den är.']);
  });

  it('K3b says in a sentence why the last lesson of a day is refused for the class’s lunch, with the clock and the minutes', async () => {
    const { service } = world({
      lunch: { lunchEnabled: true, lunchStartTime: time(11), lunchEndTime: time(13), lunchMinutes: 30 },
      lessons: [masterRow({ id: 'am', startTime: time(10), endTime: time(11, 45), dayOfWeek: 1, subjectId: 's-sv' })],
    });

    const plan = await preview(service, [base({ start: '12:10', end: '13:00', day: 1 }), base({ start: '10:00', end: '11:45', day: 1, subject: 'Svenska', teachers: BLU, room: 'A102' })]);

    expect(plan.rows[1]!.refusals[0]!.detail).toBe('7A får inte 30 minuter ledigt för lunch mån 11:00–13:00 med den här lektionen.');
  });
});

describe('K3b: the second teacher of a lesson, and the weeks it runs', () => {
  const BLU = [{ short: 'BLU', name: null, email: null, id: null }];
  const BOTH = [...base().teachers, ...BLU];

  it('K3b asks the clash scan about both teachers of a row, and holds a later row against the first’s second teacher', async () => {
    const { service, masterLessons } = world();

    await preview(service, [base({ teachers: BOTH }), base({ day: 1, start: '10:00', end: '11:00', teachers: BOTH })]);

    const candidate = masterLessons.findConflicts.mock.calls[0]![3] as { teacherId: string | null; coTeacherId: string | null };
    expect(candidate).toMatchObject({ teacherId: 't-abe', coTeacherId: 't-blu' });
    const alongside = (masterLessons.findConflicts.mock.calls[1]![4] as { alongside: Array<{ teacherId: string | null; coTeacherId: string | null; roomId: string | null; studentGroupId: string }> }).alongside;
    expect(alongside).toHaveLength(1);
    expect(alongside[0]).toMatchObject({ teacherId: 't-abe', coTeacherId: 't-blu', roomId: 'r-101', studentGroupId: 'g-7a' });
  });

  it('K3b gives the clash scan the dates of a lesson that runs a part of the year, as the days they are, and none for one that runs it all', async () => {
    const { service, masterLessons } = world();

    await preview(service, [base({ weeks: 'ODD', from: '2026-09-01', to: '2026-12-18' }), base({ day: 2 })]);

    const dated = masterLessons.findConflicts.mock.calls[0]![3] as { startDate: Date | null; endDate: Date | null; recurrence: string };
    expect(dated.startDate).toEqual(new Date('2026-09-01T00:00:00.000Z'));
    expect(dated.endDate).toEqual(new Date('2026-12-18T00:00:00.000Z'));
    expect(dated.recurrence).toBe('ODD_WEEKS');
    const whole = masterLessons.findConflicts.mock.calls[1]![3] as { startDate: Date | null; endDate: Date | null };
    expect(whole.startDate).toBeNull();
    expect(whole.endDate).toBeNull();
  });

  it('K3b holds a lesson against the dates of an earlier row, on the earlier row’s own days', async () => {
    const { service, masterLessons } = world();

    await preview(service, [base({ weeks: 'EVEN', from: '2026-09-01', to: '2026-12-18' }), base({ start: '10:00', end: '11:00' })]);

    const alongside = (masterLessons.findConflicts.mock.calls[1]![4] as { alongside: Array<{ startDate: Date | null; endDate: Date | null; recurrence: string }> }).alongside[0]!;
    expect(alongside.startDate).toEqual(new Date('2026-09-01T00:00:00.000Z'));
    expect(alongside.endDate).toEqual(new Date('2026-12-18T00:00:00.000Z'));
    expect(alongside.recurrence).toBe('EVEN_WEEKS');
  });

  it('K3b saves both teachers of a lesson in a version, and records the read of both', async () => {
    const w = world();
    (w.tx as unknown as Record<string, unknown>)['scheduleVersion'] = {
      create: jest.fn().mockImplementation(({ data }: { data: { name: string } }) => Promise.resolve({ id: 'v-new', name: data.name })),
    };

    await w.service.saveAsVersion({ academicYearId: YEAR, format: 'TABLE_CSV', files: csv([base({ teachers: BOTH })]) }, user);

    const created = (w.tx as unknown as { scheduleVersion: { create: jest.Mock } }).scheduleVersion.create.mock.calls[0]![0].data as { lessons: Array<{ teacherId: string; coTeacherId: string }> };
    expect(created.lessons[0]).toMatchObject({ teacherId: 't-abe', coTeacherId: 't-blu' });
    expect([...((recordRead as jest.Mock).mock.calls[0]![2] as Set<string>)].sort()).toEqual(['t-abe', 't-blu']);
  });

  it('K3b writes both teachers of a lesson into the school’s lessons and its post', async () => {
    (enterGrundschemaWrite as jest.Mock).mockResolvedValue('DIRECT');
    const w = world();
    const files = csv([base({ teachers: BOTH })]);
    const plan = await w.service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files }, user);

    await w.service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);

    const data = w.tx.masterLesson.createMany.mock.calls[0]![0].data as Array<{ teacherId: string; coTeacherId: string }>;
    expect(data[0]).toMatchObject({ teacherId: 't-abe', coTeacherId: 't-blu' });
  });
});

describe('K3b: the names a version is saved under', () => {
  function saving() {
    const w = world();
    (w.tx as unknown as Record<string, unknown>)['scheduleVersion'] = {
      create: jest.fn().mockImplementation(({ data }: { data: { name: string } }) => Promise.resolve({ id: 'v-new', name: data.name })),
    };
    return w;
  }
  const savedAs = async (name: string | undefined) => {
    const { service } = saving();
    const files = csv([base()]).map((file) => ({ ...file, name: name as string }));
    return (await service.saveAsVersion({ academicYearId: YEAR, format: 'TABLE_CSV', files }, user)).name;
  };

  it('K3b keeps a name of eighty characters whole, and cuts one of eighty-one to eighty and an ellipsis', async () => {
    expect(await savedAs('a'.repeat(80))).toBe(`Inläst ur fil: ${'a'.repeat(80)}`);
    expect(await savedAs('a'.repeat(81))).toBe(`Inläst ur fil: ${'a'.repeat(80)}…`);
  });

  it('K3b trims the blanks round a name and keeps one blank between words, and calls a file with no name worth keeping "schema"', async () => {
    expect(await savedAs('   Untis   2026   ')).toBe('Inläst ur fil: Untis 2026');
    expect(await savedAs('   ')).toBe('Inläst ur fil: schema');
    expect(await savedAs('')).toBe('Inläst ur fil: schema');
    expect(await savedAs(undefined)).toBe('Inläst ur fil: schema');
  });

  it('K3b refuses a file that fits no row with the sentence that says how many rows it read', async () => {
    const { service } = saving();

    const thrown = await service
      .saveAsVersion({ academicYearId: YEAR, format: 'TABLE_CSV', files: csv([base({ group: '9Z' }), base({ group: '9Y', day: 2 })]) }, user)
      .catch((error: unknown) => error as BadRequestException);

    expect((thrown as BadRequestException).getResponse()).toMatchObject({
      message: 'Ingen av filens 2 rader hör till läsåret, så ingen version sparades. Förhandsgranska filen för att se vad som saknas.',
    });
  });
});

describe('K3b: what an import says when it is refused, and what it logs when it is done', () => {
  it('K3b says in words that the file or the schedule changed since the preview, and that the rows cannot be placed', async () => {
    (enterGrundschemaWrite as jest.Mock).mockResolvedValue('DIRECT');
    const w = world();
    const files = csv([base(), base({ group: '9Z', day: 2 })]);
    const plan = await w.service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files }, user);

    await expect(w.service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: '0'.repeat(32) }, user)).rejects.toMatchObject({
      response: { message: 'Schemat eller filen har ändrats sedan förhandsvisningen. Förhandsgranska igen.', code: 'IMPORT_PLAN_CHANGED' },
    });
    await expect(w.service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user)).rejects.toMatchObject({
      response: { message: 'Importen har rader som inte går att placera och skrev ingenting.', code: 'IMPORT_HAS_REFUSALS' },
    });
  });

  it('K3b logs one line, with the format and how many lessons and posts were made, and nothing of the file', async () => {
    (enterGrundschemaWrite as jest.Mock).mockResolvedValue('DIRECT');
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const w = world();
      const files = csv([base()]);
      const plan = await w.service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files }, user);

      await w.service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);

      expect(log).toHaveBeenCalledWith('Timetable import applied [format=TABLE_CSV, created=1, posts=1]');
    } finally {
      log.mockRestore();
    }
  });

  it('K3b says in a sentence, and with the code, that a file cannot be read as the format it was sent in, and says "okänt fel" when the reader threw no error', async () => {
    const w = world();
    const spy = jest.spyOn(exchangeFiles, 'readUpload').mockImplementation(() => {
      throw 'a string and no Error';
    });
    try {
      await expect(w.service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files: csv([base()]) }, user)).rejects.toMatchObject({
        response: { message: 'Filen går inte att läsa som TABLE_CSV: okänt fel', code: 'IMPORT_UNREADABLE', params: { format: 'TABLE_CSV' } },
      });
    } finally {
      spy.mockRestore();
    }
    await expect(w.service.preview({ academicYearId: YEAR, format: 'PDF' as never, files: csv([]) }, user)).rejects.toMatchObject({ response: { message: 'Okänt format.', code: 'UNKNOWN_FORMAT' } });
  });
});

/*
 * K3b, uppföljning (granskningen av #754): det som K3b:s prov lämnar, och som skriver till databasen eller släpper en gräns: datumen och veckorna på det som importen skriver, klassen som en lektion
 * delar med en annan, och att varje läsning och skrivning får sin tidsgräns och sina perioder.
 */
describe('K3b follow-up: what an import writes of a part-year lesson, and what each door asks of the database', () => {
  const written = async () => {
    (enterGrundschemaWrite as jest.Mock).mockResolvedValue('DIRECT');
    const w = world();
    const files = csv([base({ weeks: 'ODD', from: '2026-09-01', to: '2026-12-18', extraGroups: ['7B'] })]);
    const plan = await w.service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files }, user);
    await w.service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
    return w;
  };

  it('writes the weeks and the dates of the lesson and of its post as the file said them', async () => {
    const w = await written();

    const lessonRow = w.tx.masterLesson.createMany.mock.calls[0]![0].data[0] as Record<string, unknown>;
    expect(lessonRow).toMatchObject({ recurrence: 'ODD_WEEKS', startDate: new Date('2026-09-01T00:00:00.000Z'), endDate: new Date('2026-12-18T00:00:00.000Z') });
    const postRow = w.tx.teachingRequirement.createMany.mock.calls[0]![0].data[0] as Record<string, unknown>;
    expect(postRow).toMatchObject({ recurrence: 'ODD_WEEKS', startDate: new Date('2026-09-01T00:00:00.000Z'), endDate: new Date('2026-12-18T00:00:00.000Z') });
  });

  it('writes the other class of a lesson beside it, once, for the lesson written', async () => {
    const w = await written();

    const lessonRow = w.tx.masterLesson.createMany.mock.calls[0]![0].data[0] as { id: string };
    expect(w.tx.masterLessonGroup.createMany).toHaveBeenCalledTimes(1);
    expect(w.tx.masterLessonGroup.createMany).toHaveBeenCalledWith({ data: [{ schoolId: SCHOOL, masterLessonId: lessonRow.id, studentGroupId: 'g-7b' }] });
  });

  it('gives a preview, an apply, a save and an export a time limit of their own, as a whole year of lessons takes more than the default', async () => {
    (enterGrundschemaWrite as jest.Mock).mockResolvedValue('DIRECT');
    const w = world();
    const files = csv([base()]);
    const plan = await w.service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files }, user);
    await w.service.apply({ academicYearId: YEAR, format: 'TABLE_CSV', files, fingerprint: plan.fingerprint }, user);
    const saving = world();
    (saving.tx as unknown as Record<string, unknown>)['scheduleVersion'] = { create: jest.fn().mockResolvedValue({ id: 'v', name: 'n' }) };
    await saving.service.saveAsVersion({ academicYearId: YEAR, format: 'TABLE_CSV', files }, user);
    const exporting = world();
    await exporting.service.export(YEAR, 'TABLE_CSV', user);

    const limited = expect.objectContaining({ timeoutMs: expect.any(Number) });
    for (const door of [w, saving, exporting]) {
      for (const call of door.prisma.withRls.mock.calls as unknown[][]) expect(call[2]).toEqual(limited);
      expect(door.prisma.withRls).toHaveBeenCalled();
    }
    expect(w.prisma.withRls).toHaveBeenCalledTimes(2);
  });

  it('hands the periods of the request to the reader of the file, and none when the request names none', async () => {
    const spy = jest.spyOn(exchangeFiles, 'readUpload');
    try {
      const { service } = world();
      const files = csv([base()]);
      await service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files, periods: 'HT' } as never, user);
      await service.preview({ academicYearId: YEAR, format: 'TABLE_CSV', files }, user);

      expect(spy.mock.calls[0]![2]).toEqual({ periods: 'HT' });
      expect(spy.mock.calls[1]![2]).toEqual({});
    } finally {
      spy.mockRestore();
    }
  });
});
