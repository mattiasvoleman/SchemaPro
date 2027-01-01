// Dörrarnas vakter för en elevs klass: batchen (elevfilens dörr) i ett stängt läsår, PATCH med oförändrad klass i ett
// gammalt år, och classLabel på själva första dagen.
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import type { SupabaseAdminService } from './supabase-admin.service';
import { UsersService } from './users.service';
import { STUDENT_CLASS_YEAR_NOT_OPEN, classLabel } from './placement';

const day = (v: string) => new Date(`${v}T00:00:00.000Z`);
const YEARS = [
  { id: 'past', startDate: day('2025-08-18'), isActive: false, predecessorId: null },
  { id: 'now', startDate: day('2026-08-17'), isActive: true, predecessorId: 'past' },
  { id: 'next', startDate: day('2027-08-16'), isActive: false, predecessorId: 'now' },
];
const CLASS = '11111111-1111-4111-8111-111111111111';

describe('the doors that place a pupil', () => {
  let tx: TxMock;
  let service: UsersService;
  beforeEach(() => {
    tx = createTxMock();
    service = new UsersService(createPrismaMock(tx) as unknown as PrismaService, { isConfigured: true } as unknown as SupabaseAdminService);
    tx.academicYear.findMany.mockResolvedValue(YEARS);
    tx.user.createManyAndReturn.mockImplementation(async ({ data }: { data: { id: string }[] }) => data.map((row) => ({ id: row.id })));
  });

  it('refuses in the batch a pupil in a class of a läsår that takes nobody', async () => {
    tx.studentGroup.findMany.mockResolvedValue([{ id: CLASS, kind: 'CLASS', academicYearId: 'past' }]);
    const outcomes = await service.createUninvitedMany(
      [{ id: '00000000-0000-4000-8000-000000000001', role: 'STUDENT', firstName: 'A', lastName: 'B', email: null, phone: null, studentGroupId: CLASS }],
      testUser(),
    );
    expect(outcomes[0]!.outcome).toBe('REFUSED');
    expect((outcomes[0] as unknown as { error: { getResponse(): unknown } }).error.getResponse()).toMatchObject({ code: STUDENT_CLASS_YEAR_NOT_OPEN });
  });

  it('lets a PATCH send the pupil’s unchanged class of an old läsår', async () => {
    const row = { id: 'u1', schoolId: '33333333-3333-4333-8333-333333333333', role: 'STUDENT', studentGroupId: CLASS, isActive: true, firstName: 'A', lastName: 'B', email: null, invitedAt: null, pseudonymisedAt: null, adminProfile: null, hrRead: false };
    Object.assign(tx, { $queryRaw: jest.fn().mockResolvedValue([row]) });
    tx.studentGroup.findUnique.mockResolvedValue({ kind: 'CLASS', academicYearId: 'past' });
    tx.user.update.mockResolvedValue(row);
    await expect(service.update('u1', { studentGroupId: CLASS, firstName: 'Ny' }, testUser())).resolves.toBeDefined();
  });

  it('writes no year after the class from its first day, nor for the active one', () => {
    const of = (isActive: boolean, start: string) => ({ name: '7A', academicYear: { name: '2027/28', isActive, startDate: day(start) } });
    expect(classLabel(of(false, '2027-08-16'), day('2027-08-16'))).toBe('7A');
    expect(classLabel(of(true, '2027-08-16'), day('2027-08-01'))).toBe('7A');
  });
});
