import { UserRole } from '@prisma/client';
import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import { STUDENT_CLASS_YEAR_NOT_OPEN, STUDENT_HAS_CLASS_THIS_YEAR, classLabel, moveRefusal, placementYearsOf, yearRefusal } from './placement';
import type { SupabaseAdminService } from './supabase-admin.service';
import { UsersService } from './users.service';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const year = (id: string, startDate: string, over: { isActive?: boolean; predecessorId?: string | null } = {}) => ({
  id,
  startDate: day(startDate),
  isActive: false,
  predecessorId: null,
  ...over,
});

const PAST = year('past', '2025-08-18');
const NOW = year('now', '2026-08-17', { isActive: true, predecessorId: 'past' });
const NEXT = year('next', '2027-08-16', { predecessorId: 'now' });
const AFTER = year('after', '2028-08-21', { predecessorId: 'next' });
const ALL = [PAST, NOW, NEXT, AFTER];

describe('which läsår a pupil may be placed in', () => {
  it('opens the active year and its successor; a past year and one beyond the next are closed', () => {
    const years = placementYearsOf(ALL);
    expect(years).toEqual({ activeId: 'now', nextId: 'next', laterIds: new Set(['next', 'after']) });
    expect(yearRefusal(years, 'now')).toBeNull();
    expect(yearRefusal(years, 'next')).toBeNull();
    for (const closed of ['past', 'after']) {
      expect(yearRefusal(years, closed)?.getResponse()).toMatchObject({ code: STUDENT_CLASS_YEAR_NOT_OPEN });
    }
  });

  it('takes the first later year as the next where the school made it by hand, with no predecessor', () => {
    const byHand = year('hand', '2027-08-16');
    expect(placementYearsOf([AFTER, byHand, NOW]).nextId).toBe('hand');
  });

  it('takes the successor before a year that only starts earlier than it', () => {
    const between = year('between', '2027-01-11');
    expect(placementYearsOf([NOW, between, NEXT]).nextId).toBe('next');
  });

  it('refuses nothing in a school with no active year', () => {
    const years = placementYearsOf([PAST, NEXT]);
    expect(years).toEqual({ activeId: null, nextId: null, laterIds: new Set() });
    expect(moveRefusal(years, 'past', { yearId: 'next', isActive: true })).toBeNull();
  });

  it.each([
    ['a pupil with no class', { yearId: null, isActive: true }, null],
    ['a pupil already placed in next year', { yearId: 'next', isActive: true }, null],
    ['a pupil whose class is of a past year', { yearId: 'past', isActive: true }, null],
    ['a pupil who has left', { yearId: 'now', isActive: false }, null],
    ['a pupil in a class this year', { yearId: 'now', isActive: true }, STUDENT_HAS_CLASS_THIS_YEAR],
  ])('into next year: %s', (_who, current, code) => {
    const refusal = moveRefusal(placementYearsOf(ALL), 'next', current);
    if (code === null) expect(refusal).toBeNull();
    else expect(refusal?.getResponse()).toMatchObject({ code });
  });

  it('never refuses a move into this year', () => {
    expect(moveRefusal(placementYearsOf(ALL), 'now', { yearId: 'next', isActive: true })).toBeNull();
  });
});

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const CLASS_NOW = '10000000-0000-4000-8000-000000000001';
const CLASS_NEXT = '10000000-0000-4000-8000-000000000002';
const CLASS_AFTER = '10000000-0000-4000-8000-000000000003';
const P1 = '20000000-0000-4000-8000-000000000001';
const P2 = '20000000-0000-4000-8000-000000000002';

const GROUPS: Record<string, { id: string; kind: string; academicYearId: string }> = {
  [CLASS_NOW]: { id: CLASS_NOW, kind: 'CLASS', academicYearId: 'now' },
  [CLASS_NEXT]: { id: CLASS_NEXT, kind: 'CLASS', academicYearId: 'next' },
  [CLASS_AFTER]: { id: CLASS_AFTER, kind: 'CLASS', academicYearId: 'after' },
};

describe('the läsår rule at the doors of UsersService', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let service: UsersService;
  const admin = testUser();

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    service = new UsersService(prisma as unknown as PrismaService, { isConfigured: false } as unknown as SupabaseAdminService);
    tx.academicYear.findMany.mockResolvedValue(ALL);
    tx.studentGroup.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => GROUPS[where.id] ?? null);
    tx.studentGroup.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.flatMap((id) => (GROUPS[id] ? [GROUPS[id]] : [])),
    );
    tx.user.create.mockImplementation(async ({ data }: { data: object }) => ({ id: P1, ...data }));
    tx.user.update.mockImplementation(async ({ data }: { data: object }) => ({ id: P1, role: 'STUDENT', ...data }));
    tx.user.updateMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => ({ count: where.id.in.length }));
    tx.user.createManyAndReturn.mockImplementation(async ({ data }: { data: { id: string }[] }) => data.map((row) => ({ id: row.id })));
    // No planned changes: a dry run of a mass move asks for them.
    tx.pupilChange!.findMany!.mockResolvedValue([]);
  });

  /** The row update() and bulkUpdateStudents() read under their lock. */
  const stored = (...rows: { id: string; studentGroupId: string | null; isActive?: boolean }[]) =>
    Object.assign(tx, {
      $queryRaw: jest.fn().mockResolvedValue(
        rows.map((row) => ({
          role: UserRole.STUDENT,
          isActive: true,
          schoolId: SCHOOL,
          pseudonymisedAt: null,
          adminProfile: null,
          hrRead: false,
          teaches: false,
          email: 'elev@skola.se',
          invitedAt: null,
          ...row,
        })),
      ),
    });

  const newPupil = (studentGroupId: string) => ({ role: UserRole.STUDENT, firstName: 'Elsa', lastName: 'Ek', email: 'elsa@skola.se', studentGroupId });

  it('makes a new pupil in a class of next year, and of this year, and no other', async () => {
    await service.create(newPupil(CLASS_NEXT), admin);
    await service.create(newPupil(CLASS_NOW), admin);
    expect(tx.user.create).toHaveBeenCalledTimes(2);

    await expect(service.create(newPupil(CLASS_AFTER), admin)).rejects.toMatchObject({ response: { code: STUDENT_CLASS_YEAR_NOT_OPEN } });
    expect(tx.user.create).toHaveBeenCalledTimes(2);
  });

  it('refuses the row of a closed year in a batch and writes the others', async () => {
    const person = (id: string, studentGroupId: string, email: string) => ({
      id, role: 'STUDENT' as const, firstName: 'Elev', lastName: 'Ek', email, phone: null, studentGroupId,
    });

    const outcomes = await service.createUninvitedMany([person(P1, CLASS_NEXT, 'a@skola.se'), person(P2, CLASS_AFTER, 'b@skola.se')], admin);

    expect(outcomes.map((outcome) => outcome.outcome)).toEqual(['CREATED', 'REFUSED']);
    expect(outcomes[1]).toMatchObject({ error: { response: { code: STUDENT_CLASS_YEAR_NOT_OPEN } } });
  });

  it('does not move a pupil in a class this year to next year: 409, nothing written', async () => {
    stored({ id: P1, studentGroupId: CLASS_NOW });

    await expect(service.update(P1, { studentGroupId: CLASS_NEXT }, admin)).rejects.toMatchObject({
      status: 409,
      response: { code: STUDENT_HAS_CLASS_THIS_YEAR },
    });
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it.each([
    ['has no class', { studentGroupId: null }],
    ['has left', { studentGroupId: CLASS_NOW, isActive: false }],
  ])('moves a pupil who %s into next year', async (_who, row) => {
    stored({ id: P1, ...row });
    await service.update(P1, { studentGroupId: CLASS_NEXT }, admin);
    expect(tx.user.update).toHaveBeenCalledTimes(1);
  });

  it('leaves a class of a closed year on a row that is saved unchanged', async () => {
    stored({ id: P1, studentGroupId: CLASS_AFTER });
    await service.update(P1, { studentGroupId: CLASS_AFTER, firstName: 'Nils' }, admin);
    expect(tx.user.update).toHaveBeenCalledTimes(1);
    expect(tx.academicYear.findMany).not.toHaveBeenCalled();
  });

  it('in a mass move into next year refuses those with a class this year, and the call writes nothing', async () => {
    stored({ id: P1, studentGroupId: CLASS_NOW }, { id: P2, studentGroupId: null });

    const result = await service.bulkUpdateStudents({ ids: [P1, P2], changes: { studentGroupId: CLASS_NEXT }, dryRun: true }, admin);

    expect(result.refused).toEqual([expect.objectContaining({ id: P1, code: STUDENT_HAS_CLASS_THIS_YEAR })]);
    expect(result.done).toEqual([P2]);
    expect(tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: [P2] } } }));
  });

  it('takes a pupil back into a class of this year or the next, also the one they left', async () => {
    for (const left of [CLASS_NOW, CLASS_NEXT]) {
      stored({ id: P1, studentGroupId: left, isActive: false });
      await service.update(P1, { isActive: true }, admin);
    }
    expect(tx.user.update).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['sent nothing about the class', { isActive: true }],
    ['named the class they left', { isActive: true, studentGroupId: CLASS_AFTER }],
  ])('does not take a pupil back into a class of a closed year when the call %s: nothing written', async (_how, body) => {
    stored({ id: P1, studentGroupId: CLASS_AFTER, isActive: false });
    await expect(service.update(P1, body, admin)).rejects.toMatchObject({ status: 400, response: { code: STUDENT_CLASS_YEAR_NOT_OPEN } });
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('takes a pupil back with no class, whatever class they left', async () => {
    stored({ id: P1, studentGroupId: CLASS_AFTER, isActive: false });
    await service.update(P1, { isActive: true, studentGroupId: null }, admin);
    expect(tx.user.update).toHaveBeenCalledTimes(1);
  });

  it('in a mass reactivation refuses the pupil whose class is of a closed year and takes the others', async () => {
    stored({ id: P1, studentGroupId: CLASS_AFTER, isActive: false }, { id: P2, studentGroupId: null, isActive: false });
    const result = await service.bulkUpdateStudents({ ids: [P1, P2], changes: { isActive: true }, dryRun: true }, admin);
    expect(result.refused).toEqual([expect.objectContaining({ id: P1, code: STUDENT_CLASS_YEAR_NOT_OPEN })]);
    expect(result.done).toEqual([P2]);
    expect(tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: [P2] } } }));
  });

  it('refuses the mass reactivation also when the call names the closed class the pupil is in', async () => {
    stored({ id: P1, studentGroupId: CLASS_AFTER, isActive: false });
    const result = await service.bulkUpdateStudents({ ids: [P1], changes: { isActive: true, studentGroupId: CLASS_AFTER }, dryRun: true }, admin);
    expect(result.refused).toEqual([expect.objectContaining({ id: P1, code: STUDENT_CLASS_YEAR_NOT_OPEN })]);
    expect(tx.user.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a mass move into a closed year as a whole', async () => {
    stored({ id: P1, studentGroupId: null });
    await expect(
      service.bulkUpdateStudents({ ids: [P1], changes: { studentGroupId: CLASS_AFTER }, dryRun: false }, admin),
    ).rejects.toMatchObject({ status: 400, response: { code: STUDENT_CLASS_YEAR_NOT_OPEN } });
    expect(tx.user.updateMany).not.toHaveBeenCalled();
  });
});

describe('a class as a list of the whole school says it', () => {
  const day = new Date('2027-01-01T00:00:00.000Z');
  const of = (isActive: boolean, startDate: string) => ({ name: '7A', academicYear: { name: '2027/28', isActive, startDate: new Date(`${startDate}T00:00:00.000Z`) } });

  it('names the läsår only while the pupil has not started in the class', () => {
    expect(classLabel(of(false, '2027-08-16'), day)).toBe('7A (2027/28)');
    expect(classLabel(of(true, '2026-08-17'), day)).toBe('7A');
    // A past year's class, kept by somebody who left, stands as it did.
    expect(classLabel(of(false, '2025-08-18'), day)).toBe('7A');
    expect(classLabel({ name: '7A' }, day)).toBe('7A');
    expect(classLabel(null, day)).toBeNull();
  });
});

