import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ScheduleExchangeService } from './exchange.service';

jest.mock('../year-rollover/projected-rosters', () => ({ rostersOfYear: jest.fn().mockResolvedValue({ kind: 'CURRENT' }) }));
jest.mock('../optimization/room-eligibility', () => ({ loadRosters: jest.fn().mockResolvedValue({}), gradeSpanOf: jest.fn().mockReturnValue(null) }));
jest.mock('../publication/publish-mode', () => ({
  ...jest.requireActual('../publication/publish-mode'),
  publishModeOf: jest.fn().mockResolvedValue('DIRECT'),
}));
jest.mock('../access-log/access-log', () => ({ ...jest.requireActual('../access-log/access-log'), recordRead: jest.fn().mockResolvedValue(undefined) }));

import { publishModeOf } from '../publication/publish-mode';
import { recordRead } from '../access-log/access-log';
import { YEAR_PLACEMENT_COUNTS } from '../common/placement-locks';

/*
 * K3b (skiva 12 i nattens mutationsjobb, 2026-12-14): vad utbytestjänsten FRÅGAR databasen, och vad den gör av svaret.
 *
 * ScheduleExchangeService.readYear och .load läser läsårets hela schema med tretton frågor, och de andra proven ger tjänsten en tx vars findMany svarar vad den vill, vilket
 * frågan än var. Därför överlevde 150 mutanter i de två metoderna: en `select` som tappade ett fält, ett `where` som tappade läsåret, en roll som föll ur listan över dem som
 * undervisar. Allt det är fel som i drift ger en fil utan lärarens e-post, en rad från ett annat läsår eller en lärare som saknas, och en mock säger ingenting om det.
 * Här fäster varje fråga sitt exakta svar (argumenten), och det som tjänsten gör av svaret prövas där en annan del av koden läser det.
 */

const SCHOOL = 'school-1';
const YEAR = 'year-1';
const user: AuthenticatedUser = { authId: 'a', role: Role.SCHOOL_ADMIN, userId: 'u-admin', schoolId: SCHOOL, channel: 'WEB' };

const at = (hh: number, mm = 0) => new Date(Date.UTC(1970, 0, 1, hh, mm));

function lesson(over: Record<string, unknown> = {}) {
  return {
    id: 'm1',
    studentGroupId: 'g-7a',
    subjectId: 's-ma',
    teacherId: 't-abe',
    coTeacherId: null,
    roomId: 'r-101',
    dayOfWeek: 1,
    startTime: at(8, 10),
    endTime: at(9, 10),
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

function setup(over: { lessons?: unknown[]; requirements?: unknown[]; users?: unknown[]; employments?: unknown[]; held?: unknown[]; marked?: string[] } = {}) {
  const asked = (rows: unknown[] | undefined, fallback: unknown[]) => jest.fn().mockResolvedValue(rows ?? fallback);
  const tx = {
    academicYear: {
      findUnique: jest.fn().mockResolvedValue({
        id: YEAR,
        schoolId: SCHOOL,
        name: '2026/2027',
        startDate: new Date('2026-08-17T00:00:00.000Z'),
        endDate: new Date('2027-06-11T00:00:00.000Z'),
        isActive: true,
        predecessorId: null,
        gradeNumbering: 'NIOARIG',
        school: { name: 'Högstadieskolan' },
      }),
    },
    studentGroup: { findMany: jest.fn().mockResolvedValue([{ id: 'g-7a', name: '7A', kind: 'CLASS', gradeLevel: 7, halfOfId: null }]) },
    subject: { findMany: jest.fn().mockResolvedValue([{ id: 's-ma', name: 'Matematik', code: 'MA' }]) },
    room: { findMany: jest.fn().mockResolvedValue([{ id: 'r-101', name: 'A101', code: null }]) },
    user: {
      // The people of the school who teach, then (only when a lesson names somebody else) the ones read by id.
      findMany: jest
        .fn()
        .mockResolvedValueOnce(over.users ?? [{ id: 't-abe', firstName: 'Anna', lastName: 'Berg', email: 'anna@skolan.example', isActive: true }])
        .mockResolvedValueOnce(over.held ?? []),
    },
    teacherEmployment: { findMany: asked(over.employments, [{ userId: 't-abe', signature: 'ABE' }]) },
    masterLesson: {
      findMany: asked(over.lessons, [lesson()]),
      count: jest.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(1),
    },
    frameTime: { findMany: jest.fn().mockResolvedValue([]) },
    rast: { findMany: jest.fn().mockResolvedValue([]) },
    lunchSetting: { findUnique: jest.fn().mockResolvedValue(null) },
    lunchServing: { findMany: jest.fn().mockResolvedValue([]) },
    lunchSitting: { findMany: jest.fn().mockResolvedValue([]) },
    teachingRequirement: { findMany: asked(over.requirements, []) },
    teachingBlock: { findMany: jest.fn().mockResolvedValue([]) },
    personProtection: { findMany: jest.fn().mockResolvedValue((over.marked ?? []).map((userId) => ({ userId }))) },
  };
  const prisma = { withRls: jest.fn((_user: unknown, fn: (tx: unknown) => unknown) => fn(tx)) };
  const service = new ScheduleExchangeService(prisma as never, {} as never, {} as never);
  return { service, tx, prisma };
}

beforeEach(() => {
  jest.clearAllMocks();
  (publishModeOf as jest.Mock).mockResolvedValue('DIRECT');
});

describe('ScheduleExchangeService: the year it reads (readYear)', () => {
  it('asks for the year by its id, with the fields the exchange and the pupils’ basis need and the name of the school', async () => {
    const { service, tx } = setup();

    await service.summary(YEAR, user);

    expect(tx.academicYear.findUnique).toHaveBeenCalledTimes(1);
    expect(tx.academicYear.findUnique).toHaveBeenCalledWith({
      where: { id: YEAR },
      select: {
        id: true,
        schoolId: true,
        name: true,
        startDate: true,
        endDate: true,
        isActive: true,
        predecessorId: true,
        gradeNumbering: true,
        school: { select: { name: true } },
        _count: { select: YEAR_PLACEMENT_COUNTS },
      },
    });
  });

  it('says so, in the school’s own words and with the code, when the year is not there', async () => {
    const { service, tx } = setup();
    tx.academicYear.findUnique.mockResolvedValue(null);

    await expect(service.summary(YEAR, user)).rejects.toMatchObject({ response: { message: 'Läsåret finns inte.', code: 'ACADEMIC_YEAR_NOT_FOUND' }, status: 404 });
    await expect(service.export(YEAR, 'TABLE_CSV', user)).rejects.toMatchObject({ response: { code: 'ACADEMIC_YEAR_NOT_FOUND' } });
  });
});

describe('ScheduleExchangeService.summary: what it counts', () => {
  it('counts the lessons on the board and the parked ones apart, in that order, in the year and no other', async () => {
    const { service, tx } = setup();

    const summary = await service.summary(YEAR, user);

    expect(tx.masterLesson.count).toHaveBeenNthCalledWith(1, { where: { academicYearId: YEAR, isParked: false } });
    expect(tx.masterLesson.count).toHaveBeenNthCalledWith(2, { where: { academicYearId: YEAR, isParked: true } });
    expect(summary).toMatchObject({ academicYearId: YEAR, yearName: '2026/2027', publishMode: 'DIRECT', lessons: 3, parked: 1 });
    expect(publishModeOf).toHaveBeenCalledWith(tx, SCHOOL);
  });

  it('reads the signatures of the year and the teachers of the lessons that are not parked, and nothing more of either', async () => {
    const { service, tx } = setup();

    await service.summary(YEAR, user);

    expect(tx.teacherEmployment.findMany).toHaveBeenCalledWith({ where: { academicYearId: YEAR }, select: { userId: true, signature: true } });
    expect(tx.masterLesson.findMany).toHaveBeenCalledWith({ where: { academicYearId: YEAR, isParked: false }, select: { teacherId: true, coTeacherId: true } });
  });

  it('counts each person who teaches once, a co-teacher included, and counts as unsigned one whose signature is nothing but blanks', async () => {
    const { service } = setup({
      lessons: [
        { teacherId: 't-abe', coTeacherId: 't-blu' },
        { teacherId: 't-abe', coTeacherId: null },
        { teacherId: 't-nosig', coTeacherId: 't-blank' },
        { teacherId: null, coTeacherId: null },
      ],
      employments: [
        { userId: 't-abe', signature: 'ABE' },
        { userId: 't-blu', signature: null },
        { userId: 't-nosig', signature: '' },
        { userId: 't-blank', signature: '   ' },
      ],
    });

    const summary = await service.summary(YEAR, user);

    expect(summary.teachers).toBe(4);
    // t-blu has no signature, t-nosig an empty one, t-blank only blanks: three of the four.
    expect(summary.teachersWithoutSignature).toBe(3);
  });
});

describe('ScheduleExchangeService.export: the reads of load', () => {
  it('reads the year’s groups, the school’s subjects and rooms, and the people who can teach, each with exactly the fields the file is made of', async () => {
    const { service, tx } = setup();

    await service.export(YEAR, 'TABLE_CSV', user);

    expect(tx.studentGroup.findMany).toHaveBeenCalledWith({ where: { academicYearId: YEAR }, select: { id: true, name: true, kind: true, gradeLevel: true, halfOfId: true } });
    expect(tx.subject.findMany).toHaveBeenCalledWith({ select: { id: true, name: true, code: true } });
    expect(tx.room.findMany).toHaveBeenCalledWith({ select: { id: true, name: true, code: true } });
    // A teacher and an administrator (who may teach), and nobody else: not a pupil, not a guardian.
    expect(tx.user.findMany).toHaveBeenNthCalledWith(1, {
      where: { role: { in: ['TEACHER', 'SCHOOL_ADMIN'] } },
      select: { id: true, firstName: true, lastName: true, email: true, isActive: true },
    });
    expect(tx.teacherEmployment.findMany).toHaveBeenCalledWith({ where: { academicYearId: YEAR }, select: { userId: true, signature: true } });
  });

  it('reads the lessons on the board with everything an exchange file says of one, and not the parked ones', async () => {
    const { service, tx } = setup();

    await service.export(YEAR, 'TABLE_CSV', user);

    expect(tx.masterLesson.findMany).toHaveBeenCalledWith({
      where: { academicYearId: YEAR, isParked: false },
      select: {
        id: true,
        studentGroupId: true,
        subjectId: true,
        teacherId: true,
        coTeacherId: true,
        roomId: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
        recurrence: true,
        startDate: true,
        endDate: true,
        isLocked: true,
        isGenerated: true,
        exemptFrom: true,
        extraGroups: { select: { studentGroupId: true } },
        participants: { select: { studentId: true } },
      },
    });
  });

  it('reads the posts, the blocks and the lunch sittings of the year, and the school’s frames, rasts, lunch setting and servings', async () => {
    const { service, tx } = setup();

    await service.export(YEAR, 'TABLE_CSV', user);

    expect(tx.teachingRequirement.findMany).toHaveBeenCalledWith({
      where: { academicYearId: YEAR },
      select: {
        id: true,
        studentGroupId: true,
        subjectId: true,
        teacherId: true,
        coTeacherId: true,
        lessonsPerWeek: true,
        minutesPerLesson: true,
        lessonLengths: true,
        recurrence: true,
        startDate: true,
        endDate: true,
        blockId: true,
      },
    });
    expect(tx.teachingBlock.findMany).toHaveBeenCalledWith({ where: { academicYearId: YEAR }, select: { id: true, name: true } });
    expect(tx.lunchSitting.findMany).toHaveBeenCalledWith({
      where: { academicYearId: YEAR },
      select: { studentGroupId: true, dayOfWeek: true, startTime: true, endTime: true, startDate: true, endDate: true },
    });
    expect(tx.frameTime.findMany).toHaveBeenCalledWith();
    expect(tx.rast.findMany).toHaveBeenCalledWith();
    expect(tx.lunchServing.findMany).toHaveBeenCalledWith();
    expect(tx.lunchSetting.findUnique).toHaveBeenCalledWith({ where: { schoolId: SCHOOL } });
  });

  it('asks for nobody by id, and for no protection, when every holder of a lesson is among the people who can teach', async () => {
    const { service, tx } = setup({ lessons: [lesson({ teacherId: 't-abe', coTeacherId: null })] });

    await service.export(YEAR, 'TABLE_CSV', user);

    expect(tx.user.findMany).toHaveBeenCalledTimes(1);
    expect(tx.personProtection.findMany).not.toHaveBeenCalled();
  });
});

describe('ScheduleExchangeService.export: a lesson held by somebody who is not a teacher', () => {
  const HELD = [{ id: 'u-held', firstName: 'Hilda', lastName: 'Hållare', email: 'hilda@skolan.example', isActive: true }];

  it('reads the holder by id (the lesson’s teacher and co-teacher, a post’s too, each once) and names them in the file', async () => {
    const { service, tx } = setup({
      lessons: [lesson({ teacherId: 'u-held', coTeacherId: 'u-co' }), lesson({ id: 'm2', teacherId: 'u-held', coTeacherId: null })],
      requirements: [{ id: 'r1', studentGroupId: 'g-7a', subjectId: 's-ma', teacherId: 'u-req', coTeacherId: 'u-held', lessonsPerWeek: 1, minutesPerLesson: 60, lessonLengths: [], recurrence: 'ALL_WEEKS', startDate: null, endDate: null, blockId: null }],
      held: HELD,
    });

    const file = await service.export(YEAR, 'TABLE_CSV', user);

    expect(tx.user.findMany).toHaveBeenNthCalledWith(2, {
      where: { id: { in: ['u-held', 'u-co', 'u-req'] } },
      select: { id: true, firstName: true, lastName: true, email: true, isActive: true },
    });
    expect(tx.personProtection.findMany).toHaveBeenCalledWith({ where: { schoolId: SCHOOL }, select: { userId: true } });
    expect(file.notes.filter((note) => note.includes('skyddad identitet'))).toEqual([]);
  });

  it('says in one sentence, in the singular, that a lesson is held by a person with a protected identity, and leaves the person out', async () => {
    const { service } = setup({ lessons: [lesson({ teacherId: 'u-held' })], held: HELD, marked: ['u-held'] });

    const file = await service.export(YEAR, 'TABLE_CSV', user);

    expect(file.notes).toContain('1 lektion hålls av en person med skyddad identitet som inte är lärare eller administratör. Personen nämns inte i filen och lektionen står utan lärare.');
    expect(file.body.toString('utf8')).not.toContain('Hilda');
  });

  it('says it in the plural for two lessons, and counts the lesson where the protected person is the co-teacher too, once each', async () => {
    const { service } = setup({
      lessons: [lesson({ id: 'm1', teacherId: 'u-held' }), lesson({ id: 'm2', teacherId: 't-abe', coTeacherId: 'u-held' }), lesson({ id: 'm3', teacherId: 't-abe' })],
      held: HELD,
      marked: ['u-held'],
    });

    const file = await service.export(YEAR, 'TABLE_CSV', user);

    expect(file.notes.some((note) => note.startsWith('2 lektioner hålls av en person med skyddad identitet'))).toBe(true);
  });

  it('names a holder who is not protected, and says nothing about protection when nobody is', async () => {
    const { service } = setup({ lessons: [lesson({ teacherId: 'u-held' })], held: HELD, marked: ['u-someone-else'] });

    const file = await service.export(YEAR, 'TABLE_CSV', user);

    expect(file.body.toString('utf8')).toContain('Hilda');
    expect(file.notes.filter((note) => note.includes('skyddad identitet'))).toEqual([]);
  });

  it('records the read of the people the file names, as a read of PEOPLE by the channel of the caller', async () => {
    const { service, tx } = setup();

    await service.export(YEAR, 'TABLE_CSV', user);

    expect(recordRead).toHaveBeenCalledWith(tx, 'PEOPLE', expect.any(Set), 'WEB');
    const named = (recordRead as jest.Mock).mock.calls[0]![2] as Set<string>;
    expect([...named]).toEqual(['t-abe']);
  });

  it('refuses a format it does not know before it reads anything, with the code the page words', async () => {
    const { service, prisma } = setup();

    await expect(service.export(YEAR, 'NOT_A_FORMAT' as never, user)).rejects.toMatchObject({ response: { message: 'Okänt format.', code: 'UNKNOWN_FORMAT' } });
    expect(prisma.withRls).not.toHaveBeenCalled();
  });
});
