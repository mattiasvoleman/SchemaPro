import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import { PupilOnboardingService } from './pupil-onboarding.service';

const admin = testUser({ schoolId: 'school-1' });
const PUPIL = 'd0000000-0000-4000-8000-000000000001';
const MATE = 'd0000000-0000-4000-8000-000000000002';
const GUARDIAN = 'e0000000-0000-4000-8000-000000000001';
const ACTIVE = { name: '2026/27', isActive: true, startDate: new Date('2026-08-17') };

interface Stand {
  pupil?: object | null;
  links?: object[];
  halves?: { id: string; name: string }[];
  teaching?: { id: string; name: string }[];
  posts?: object[];
  members?: { studentGroupId: string; studentId: string }[];
  lists?: { id: string; title: string }[];
  entries?: object[];
  asks?: object[];
  status?: object[];
}

function setup(stand: Stand = {}) {
  const tx: TxMock = createTxMock();
  const service = new PupilOnboardingService(createPrismaMock(tx) as unknown as PrismaService);
  tx['user']!['findFirst']!.mockResolvedValue(
    stand.pupil === undefined
      ? {
          id: PUPIL,
          firstName: 'Elsa',
          lastName: 'Ek',
          email: 'elsa@example.com',
          phone: null,
          isActive: true,
          invitedAt: null,
          adultDate: null,
          studentGroup: { id: 'c7a', name: '7A', academicYearId: 'y1', academicYear: ACTIVE },
        }
      : stand.pupil,
  );
  tx['guardianStudent']!['findMany']!.mockResolvedValue(stand.links ?? []);
  tx['academicYear']!['findFirst']!.mockResolvedValue({ id: 'y1' });
  tx['academicYear']!['findUnique']!.mockResolvedValue({ isActive: true, predecessorId: null });
  tx['studentGroup']!['findMany']!.mockImplementation(async (args: { where: { kind: string } }) =>
    args.where.kind === 'CLASS' ? [{ id: 'c7a', halves: stand.halves ?? [] }] : (stand.teaching ?? []),
  );
  tx['user']!['findMany']!.mockResolvedValue([
    { id: PUPIL, studentGroupId: 'c7a' },
    { id: MATE, studentGroupId: 'c7a' },
  ]);
  tx['teachingRequirement']!['findMany']!.mockResolvedValue(stand.posts ?? []);
  tx['studentGroupMember']!['findMany']!.mockImplementation(async (args: { where: { studentId?: string } }) => {
    const rows = stand.members ?? [];
    if (args.where.studentId === undefined) return rows;
    const names = [...(stand.halves ?? []).map((half) => ({ ...half, halfOfId: 'c7a' })), ...(stand.teaching ?? []).map((group) => ({ ...group, halfOfId: null }))];
    return rows.filter((row) => row.studentId === args.where.studentId).map((row) => ({ studentGroup: names.find((group) => group.id === row.studentGroupId) }));
  });
  tx['consentList']!['findMany']!.mockResolvedValue(stand.lists ?? []);
  tx['consentEntry']!['findMany']!.mockResolvedValue(stand.entries ?? []);
  tx['consentAsk']!['findMany']!.mockResolvedValue(stand.asks ?? []);
  tx.$queryRaw = jest.fn(async () => stand.status ?? []);
  return { tx, service };
}

/** The read-log calls: each kind with the people it names. */
const reads = (tx: TxMock) =>
  (tx.$executeRaw.mock.calls as unknown[][])
    .map(([statement]) => (statement as { values: unknown[] }).values)
    .filter((values) => values.length === 3)
    .map(([kind, , ids]) => [kind, ids]);

const LINK = { id: 'l1', guardian: { id: GUARDIAN, firstName: 'Vera', lastName: 'Vik', email: 'vera@example.com', invitedAt: null, isActive: true } };
const LISTS = [
  { id: 'k-answered', title: 'Foto' },
  { id: 'k-waiting', title: 'Utflykt' },
  { id: 'k-new', title: 'Simning' },
];

describe('PupilOnboardingService.read', () => {
  it('answers the class, what is left, and reads nothing it does not need', async () => {
    const { tx, service } = setup();
    const view = await service.read(PUPIL, admin);
    expect(view.placement).toEqual({ classId: 'c7a', className: '7A', academicYearId: 'y1', academicYearName: '2026/27', isActive: true, starts: null });
    expect(view.remaining.map((row) => row.code)).toEqual(['NO_GUARDIAN', 'PUPIL_NOT_INVITED']);
    // No halves and no groups: no roster of the class is read.
    expect(tx['user']!['findMany']).not.toHaveBeenCalled();
    expect(tx['consentEntry']!['findMany']).not.toHaveBeenCalled();
  });

  it('asks the database for a pupil of the school, and answers 404 for anybody else', async () => {
    const { tx, service } = setup({ pupil: null });
    await expect(service.read(PUPIL, admin)).rejects.toMatchObject({ status: 404, response: { code: 'PERSON_NOT_FOUND' } });
    expect(tx['user']!['findFirst']!.mock.calls[0]![0].where).toEqual({ id: PUPIL, schoolId: 'school-1', role: 'STUDENT' });
    expect(reads(tx)).toEqual([]);
  });

  it('says which half and which divisions the pupil is not in', async () => {
    const { service } = setup({
      halves: [{ id: 'h1', name: '7A-1' }],
      teaching: [
        { id: 'fr', name: 'Franska' },
        { id: 'es', name: 'Spanska' },
      ],
      posts: [
        { studentGroupId: 'fr', blockId: 'b1', subjectId: 's-fr' },
        { studentGroupId: 'es', blockId: 'b1', subjectId: 's-es' },
      ],
      members: [
        { studentGroupId: 'fr', studentId: MATE },
        { studentGroupId: 'es', studentId: 'd9' },
      ],
    });
    // One of two classmates in the block's groups is half, not more: the class is not divided yet.
    expect((await service.read(PUPIL, admin)).divisions).toEqual([]);

    const divided = setup({
      halves: [{ id: 'h1', name: '7A-1' }],
      teaching: [
        { id: 'fr', name: 'Franska' },
        { id: 'es', name: 'Spanska' },
      ],
      posts: [
        { studentGroupId: 'fr', blockId: 'b1', subjectId: 's-fr' },
        { studentGroupId: 'es', blockId: 'b1', subjectId: 's-es' },
      ],
      members: [
        { studentGroupId: 'fr', studentId: MATE },
        { studentGroupId: 'es', studentId: 'd3' },
      ],
    });
    divided.tx['user']!['findMany']!.mockResolvedValue([
      { id: PUPIL, studentGroupId: 'c7a' },
      { id: MATE, studentGroupId: 'c7a' },
      { id: 'd3', studentGroupId: 'c7a' },
    ]);
    const view = await divided.service.read(PUPIL, admin);
    expect(view.divisions).toEqual([{ key: 'block:b1', groups: [{ id: 'fr', name: 'Franska' }, { id: 'es', name: 'Spanska' }], member: false }]);
    expect(view.halfId).toBeNull();
    expect(view.remaining).toContainEqual({ code: 'NO_HALF', area: 'PLANERING', groups: ['7A-1'] });
    expect(view.remaining).toContainEqual({ code: 'PARALLEL_GROUP', area: 'PLANERING', key: 'block:b1', groups: ['Franska', 'Spanska'] });
  });

  it('says a class of a year that has not begun by its first day', async () => {
    const next = { name: '2027/28', isActive: false, startDate: new Date('2999-08-16') };
    const { service } = setup({
      pupil: {
        id: PUPIL,
        firstName: 'Elsa',
        lastName: 'Ek',
        email: null,
        phone: null,
        isActive: true,
        invitedAt: null,
        adultDate: null,
        studentGroup: { id: 'c7a', name: '7A', academicYearId: 'y2', academicYear: next },
      },
    });
    expect((await service.read(PUPIL, admin)).placement).toMatchObject({ isActive: false, starts: '2999-08-16' });
  });

  it('counts a pupil of age from the day set for it, and does not ask them for a guardian', async () => {
    const of = async (adultFrom: string) => {
      const { service } = setup({
        pupil: { id: PUPIL, firstName: 'Elsa', lastName: 'Ek', email: null, phone: null, isActive: true, invitedAt: null, adultDate: { adultFrom: new Date(adultFrom) }, studentGroup: null },
      });
      return service.read(PUPIL, admin);
    };
    const grown = await of('2020-01-01');
    expect(grown.pupil).toMatchObject({ adultFrom: '2020-01-01', ofAge: true });
    expect(grown.remaining.map((row) => row.code)).toEqual(['NO_CLASS']);
    const young = await of('2999-01-01');
    expect(young.pupil.ofAge).toBe(false);
    expect(young.remaining.map((row) => row.code)).toEqual(['NO_CLASS', 'NO_GUARDIAN']);
    // A pupil with no class chooses among the active year's groups.
    expect(young.groupYearId).toBe('y1');
  });

  it('asks about the open lists with neither an answer nor a request that waits', async () => {
    const { tx, service } = setup({
      lists: LISTS,
      entries: [{ id: 'e1', listId: 'k-answered', kind: 'GRANTED', recordedAt: new Date('2026-09-01T08:00:00Z') }],
      asks: [
        { ackRequestId: 'r1', listId: 'k-waiting', createdAt: new Date('2026-09-02T08:00:00Z') },
        // Asked of the class before this pupil came: no row of it for them.
        { ackRequestId: 'r2', listId: 'k-new', createdAt: new Date('2026-08-20T08:00:00Z') },
      ],
      status: [{ request_id: 'r1', student_id: PUPIL, asked: 1, waiting: 1, met: false }],
    });
    expect((await service.read(PUPIL, admin)).consents).toEqual([{ listId: 'k-new', title: 'Simning' }]);
    expect(tx['consentList']!['findMany']!.mock.calls[0]![0].where).toEqual({ schoolId: 'school-1', studentGroupId: 'c7a', closedAt: null });
  });

  it('is read in the läslogg as the pupil and their guardians, and the pupil as a group’s', async () => {
    const { tx, service } = setup({ links: [LINK] });
    const view = await service.read(PUPIL, admin);
    expect(view.guardians).toEqual([
      { linkId: 'l1', guardianId: GUARDIAN, firstName: 'Vera', lastName: 'Vik', email: 'vera@example.com', invitedAt: null, isActive: true },
    ]);
    expect(reads(tx)).toEqual([
      ['PEOPLE', [PUPIL, GUARDIAN]],
      ['GUARDIANS', [PUPIL, GUARDIAN]],
      ['ROSTER', [PUPIL]],
    ]);
  });
});
