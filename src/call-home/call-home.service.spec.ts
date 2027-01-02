import { Prisma } from '@prisma/client';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { Role } from '../auth/enums/role.enum';
import * as roster from '../calendar/lesson-roster';
import * as movedFrom from '../calendar/moved-from';
import type { PrismaService } from '../database/prisma.service';
import { CallHomeService } from './call-home.service';

const SCHOOL = 'school-1';
const TEACHER = 'a0000000-0000-4000-8000-000000000001';
const PUPIL = 'd0000000-0000-4000-8000-000000000001';
const GUARDIAN = 'e0000000-0000-4000-8000-000000000001';
const LESSON = { id: 'l1', subjectId: 's1', studentGroupId: 'g1', extraGroups: [] };
const teacher = testUser({ role: Role.TEACHER, userId: TEACHER, schoolId: SCHOOL });

interface Stand {
  mentor?: boolean;
  lessons?: object[];
  /** Who the register lists on today's lesson. */
  listed?: string[];
  rows?: object[];
  mentees?: string[];
}

function setup(stand: Stand = {}) {
  const tx: TxMock = createTxMock();
  const service = new CallHomeService(createPrismaMock(tx) as unknown as PrismaService);
  const asked: string[] = [];
  tx.$queryRaw = jest.fn(async (statement: Prisma.Sql) => {
    const text = statement.sql;
    asked.push(text);
    if (text.includes('call_home_contacts')) return stand.rows ?? [];
    if (text.includes('AS "ok"')) return [{ ok: stand.mentor ?? false }];
    return [{ ids: stand.mentees ?? [] }];
  });
  tx['calendarLesson']!['findMany']!.mockResolvedValue(stand.lessons ?? []);
  jest.spyOn(movedFrom, 'schoolDayOf').mockResolvedValue('2027-01-11');
  const rosters = jest.spyOn(roster, 'calendarLessonRosters').mockResolvedValue(new Map([['l1', new Set(stand.listed ?? [])]]));
  return { tx, service, asked, rosters };
}

/** The read-log calls: each kind with the people it names. */
const reads = (tx: TxMock) =>
  (tx.$executeRaw.mock.calls as unknown[][])
    .map(([statement]) => (statement as { values: unknown[] }).values)
    .filter((values) => values.length === 3)
    .map(([kind, , ids]) => [kind, ids]);

const guardianRow = { personId: GUARDIAN, isPupil: false, firstName: 'Vera', lastName: 'Vik', phone: '070-111 11 11' };
const REFUSED = { status: 403, response: { code: 'CALL_HOME_NOT_YOURS' } };

afterEach(() => jest.restoreAllMocks());

describe('CallHomeService.contacts', () => {
  it('answers the mentor without asking about lessons', async () => {
    const { tx, service } = setup({ mentor: true, rows: [guardianRow] });
    await expect(service.contacts(PUPIL, teacher)).resolves.toEqual({
      ofAge: false,
      pupilPhone: null,
      guardians: [{ id: GUARDIAN, firstName: 'Vera', lastName: 'Vik', phone: '070-111 11 11' }],
    });
    expect(tx['calendarLesson']!['findMany']).not.toHaveBeenCalled();
  });

  it('answers a teacher who has the pupil on a lesson of the school’s today, not cancelled', async () => {
    const { tx, service, rosters } = setup({ lessons: [LESSON], listed: [PUPIL], rows: [guardianRow] });
    await expect(service.contacts(PUPIL, teacher)).resolves.toMatchObject({ guardians: [{ id: GUARDIAN }] });
    expect(tx['calendarLesson']!['findMany']!.mock.calls[0]![0].where).toEqual({
      schoolId: SCHOOL,
      date: new Date('2027-01-11T00:00:00.000Z'),
      status: { not: 'CANCELLED' },
      teachers: { some: { teacherId: TEACHER } },
    });
    // The register's own list: a pupil moved elsewhere for the day is not on it.
    expect(rosters).toHaveBeenCalledWith(tx, [LESSON], { pupils: 'ACTIVE', among: [PUPIL] });
  });

  it.each([
    ['no lesson today', { lessons: [] }],
    ['a lesson today that does not list the pupil', { lessons: [LESSON], listed: [] }],
  ])('refuses a teacher who is not the mentor and has %s, and asks the database for no number', async (_what, stand) => {
    const { tx, service, asked } = setup({ ...stand, rows: [guardianRow] });
    await expect(service.contacts(PUPIL, teacher)).rejects.toMatchObject(REFUSED);
    expect(asked.some((text) => text.includes('call_home_contacts'))).toBe(false);
    expect(reads(tx)).toEqual([]);
  });

  it('is read in the läslogg as the pupil and the guardians named, and the guardians’ numbers', async () => {
    const { tx, service } = setup({ mentor: true, rows: [guardianRow] });
    await service.contacts(PUPIL, teacher);
    expect(reads(tx)).toEqual([
      ['GUARDIANS', [PUPIL, GUARDIAN]],
      ['PEOPLE', [GUARDIAN]],
    ]);
  });

  it('answers a pupil of age with their own number and no guardian, and logs the pupil', async () => {
    const { tx, service } = setup({ mentor: true, rows: [{ personId: PUPIL, isPupil: true, firstName: 'Elsa', lastName: 'Ek', phone: '070-222 22 22' }] });
    await expect(service.contacts(PUPIL, teacher)).resolves.toEqual({ ofAge: true, pupilPhone: '070-222 22 22', guardians: [] });
    expect(reads(tx)).toEqual([['PEOPLE', [PUPIL]]]);
  });

  it('enters each read with the client it was asked from', async () => {
    const channels = (tx: TxMock) => (tx.$executeRaw.mock.calls as unknown[][]).map(([statement]) => (statement as { values: unknown[] }).values[1]);
    const { tx, service } = setup({ mentor: true, rows: [guardianRow] });
    await service.contacts(PUPIL, { ...teacher, channel: 'APP' });
    expect(channels(tx)).toEqual(['APP', 'APP']);
    const list = setup({ mentees: [PUPIL] });
    list.tx['user']!['findMany']!.mockResolvedValue([{ id: PUPIL, firstName: 'Elsa', lastName: 'Ek', studentGroup: null }]);
    await list.service.mentees({ ...teacher, channel: 'WEB' });
    expect(channels(list.tx)).toEqual(['WEB']);
  });

  it('logs nothing where no number is given out', async () => {
    for (const rows of [[], [{ personId: PUPIL, isPupil: true, firstName: 'Elsa', lastName: 'Ek', phone: null }]]) {
      const { tx, service } = setup({ mentor: true, rows });
      await expect(service.contacts(PUPIL, teacher)).resolves.toEqual({ ofAge: rows.length > 0, pupilPhone: null, guardians: [] });
      expect(reads(tx)).toEqual([]);
    }
  });
});

describe('CallHomeService.mentees', () => {
  it('lists the mentees by name and class, asks for no number, and logs the class list', async () => {
    const { tx, service, asked } = setup({ mentees: [PUPIL] });
    tx['user']!['findMany']!.mockResolvedValue([{ id: PUPIL, firstName: 'Elsa', lastName: 'Ek', studentGroup: { name: '7A' } }]);
    await expect(service.mentees(teacher)).resolves.toEqual({ pupils: [{ id: PUPIL, firstName: 'Elsa', lastName: 'Ek', className: '7A' }] });
    expect(tx['user']!['findMany']!.mock.calls[0]![0]).toMatchObject({
      where: { id: { in: [PUPIL] }, schoolId: SCHOOL, role: 'STUDENT', isActive: true },
      select: { id: true, firstName: true, lastName: true, studentGroup: { select: { name: true } } },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    });
    expect(asked.some((text) => text.includes('call_home_contacts'))).toBe(false);
    expect(reads(tx)).toEqual([['ROSTER', [PUPIL]]]);
  });

  it('reads nobody for a teacher who mentors nobody', async () => {
    const { tx, service } = setup({ mentees: [] });
    await expect(service.mentees(teacher)).resolves.toEqual({ pupils: [] });
    expect(tx['user']!['findMany']).not.toHaveBeenCalled();
    expect(reads(tx)).toEqual([]);
  });
});
