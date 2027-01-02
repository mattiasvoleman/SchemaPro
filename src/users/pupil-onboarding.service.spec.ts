import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import * as rosters from '../year-rollover/projected-rosters';
import { PupilOnboardingService } from './pupil-onboarding.service';

const admin = testUser({ schoolId: 'school-1' });
const PUPIL = 'd0000000-0000-4000-8000-000000000001';
const MATE = 'd0000000-0000-4000-8000-000000000002';
const GUARDIAN = 'e0000000-0000-4000-8000-000000000001';
const ACTIVE = { name: '2026/27', isActive: true, startDate: new Date('2026-08-17') };
const YEARS = [
  { id: 'y1', name: '2026/27', isActive: true, startDate: new Date('2026-08-17'), predecessorId: null },
  { id: 'y2', name: '2027/28', isActive: false, startDate: new Date('2027-08-16'), predecessorId: 'y1' },
];
/** The classes as the database holds them: 7A of this year, 8A of the next. */
const CLASSES: Record<string, { name: string; academicYearId: string }> = {
  c7a: { name: '7A', academicYearId: 'y1' },
  c8a: { name: '8A', academicYearId: 'y2' },
  // Of a year before the active one.
  c6a: { name: '6A', academicYearId: 'y0' },
};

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
  tx['academicYear']!['findMany']!.mockResolvedValue(YEARS);
  tx['studentGroup']!['findMany']!.mockImplementation(async (args: { where: { kind: string; id?: { in: string[] } } }) =>
    args.where.kind === 'CLASS'
      ? (args.where.id?.in ?? ['c7a']).map((id) => ({ id, name: CLASSES[id]!.name, halves: stand.halves ?? [] }))
      : (stand.teaching ?? []),
  );
  tx['studentGroup']!['findFirst']!.mockImplementation(async ({ where }: { where: { id: string; academicYearId: string } }) => {
    const found = CLASSES[where.id];
    return found?.academicYearId === where.academicYearId ? { id: where.id, name: found.name } : null;
  });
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
  tx['personProtection']!['findMany']!.mockResolvedValue([]);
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
    expect(tx['studentGroup']!['findFirst']).not.toHaveBeenCalled();
    expect(tx['consentEntry']!['findMany']).not.toHaveBeenCalled();
  });

  it('says that a pupil has a protected identity, asked of that pupil alone, and says nothing where they have none', async () => {
    const { tx, service } = setup();
    await expect(service.read(PUPIL, admin)).resolves.not.toHaveProperty('pupil.protectedIdentity');
    tx['personProtection']!['findMany']!.mockResolvedValue([{ userId: PUPIL }]);
    await expect(service.read(PUPIL, admin)).resolves.toHaveProperty('pupil.protectedIdentity', true);
    expect(tx['personProtection']!['findMany']).toHaveBeenLastCalledWith({ where: { schoolId: 'school-1', userId: { in: [PUPIL] } }, select: { userId: true } });
  });

  it('sets out a guardian’s number to call from, and not that of a guardian with a protected identity or an ended one', async () => {
    const OTHER = '33333333-3333-4333-8333-333333333333';
    const ENDED = '44444444-4444-4444-8444-444444444444';
    const { tx, service } = setup({
      links: [
        { ...LINK, guardian: { ...LINK.guardian, phone: ' 070-111 11 11 ' } },
        { id: 'l2', guardian: { ...LINK.guardian, id: OTHER, firstName: 'Dold', phone: '070-222 22 22' } },
        { id: 'l3', guardian: { ...LINK.guardian, id: ENDED, firstName: 'Slutat', phone: '070-333 33 33', isActive: false } },
      ],
    });
    tx['personProtection']!['findMany']!.mockResolvedValue([{ userId: OTHER }]);
    const view = await service.read(PUPIL, admin);
    expect(view.guardians.map((guardian) => [guardian.firstName, guardian.phone, guardian.protectedIdentity])).toEqual([
      ['Vera', '070-111 11 11', undefined],
      ['Dold', null, true],
      ['Slutat', null, undefined],
    ]);
    // The mark is the guardian’s own: the pupil has none.
    expect(view.pupil).not.toHaveProperty('protectedIdentity');
  });

  it('asks the database for a pupil of the school, and answers 404 for anybody else', async () => {
    const { tx, service } = setup({ pupil: null });
    await expect(service.read(PUPIL, admin)).rejects.toMatchObject({ status: 404, response: { code: 'PERSON_NOT_FOUND' } });
    expect(tx['user']!['findFirst']!.mock.calls[0]![0].where).toEqual({ id: PUPIL, schoolId: 'school-1', role: 'STUDENT' });
    expect(reads(tx)).toEqual([]);
  });

  // Half an hour past midnight in Sweden, where it is the 15th; the day before in UTC. The 14th has passed in Sweden alone.
  it.each([
    ['2027-03-15', {}],
    ['2027-03-14', { overdue: true }],
  ])('calls a first day of %s passed by Sweden’s day, and not the day itself', async (date, overdue) => {
    jest.useFakeTimers({ now: new Date('2027-03-14T23:30:00Z'), doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    const { tx, service } = setup({
      pupil: { id: PUPIL, firstName: 'Elsa', lastName: 'Ek', email: null, phone: null, isActive: true, invitedAt: null, adultDate: null, studentGroup: null },
    });
    tx['pupilChange']!['findFirst']!.mockResolvedValue({ date: new Date(`${date}T00:00:00Z`), studentGroup: { id: 'c7b', name: '7B' } });
    const view = await service.read(PUPIL, admin);
    jest.useRealTimers();
    expect(view.start).toEqual({ date, classId: 'c7b', className: '7B', ...overdue });
  });

  it.each([
    ['2099-03-15', false],
    ['2020-03-15', true],
  ])('says the first day %s of a pupil in no class, and counts them without a class once it has passed', async (date, overdue) => {
    const { tx, service } = setup({
      pupil: { id: PUPIL, firstName: 'Elsa', lastName: 'Ek', email: null, phone: null, isActive: true, invitedAt: null, adultDate: null, studentGroup: null },
    });
    tx['pupilChange']!['findFirst']!.mockResolvedValue({ date: new Date(`${date}T00:00:00Z`), studentGroup: { id: 'c7b', name: '7B' } });
    const view = await service.read(PUPIL, admin);
    expect(view.start).toEqual({ date, classId: 'c7b', className: '7B', ...(overdue ? { overdue: true } : {}) });
    expect(view.remaining.map((row) => row.code).includes('NO_CLASS')).toBe(overdue);
    expect(tx['pupilChange']!['findFirst']!.mock.calls[0]![0].where).toEqual({
      schoolId: 'school-1', studentId: PUPIL, kind: 'START', doneAt: null, refusedAt: null, studentGroupId: { not: null },
    });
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
    expect(view.divisions).toEqual([{ key: 'es,fr', groups: [{ id: 'fr', name: 'Franska' }, { id: 'es', name: 'Spanska' }], member: false, asked: true }]);
    expect(view.halfId).toBeNull();
    expect(view.remaining).toContainEqual({ code: 'NO_HALF', area: 'PLANERING', groups: ['7A-1'] });
    expect(view.remaining).toContainEqual({ code: 'PARALLEL_GROUP', area: 'PLANERING', key: 'es,fr', groups: ['Franska', 'Spanska'] });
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
    expect(young.year).toEqual({ id: 'y1', name: '2026/27', isActive: true });
    expect(young.yearClass).toBeNull();
  });

  describe('the läsår the halves and groups are of', () => {
    afterEach(() => jest.restoreAllMocks());

    /** The projection of the next year: the pupil moves from 7A to 8A. */
    const projected = () =>
      jest.spyOn(rosters, 'rostersOfYear').mockImplementation(async (_tx, _viewer, yearId) =>
        yearId === 'y2'
          ? { kind: 'PROJECTED', homeOf: new Map([[PUPIL, 'c8a']]), counts: { moved: 1, graduates: 0, unplaced: 0 }, membershipsOutOfDate: { missing: 0, stale: 0 } }
          : rosters.CURRENT,
      );

    it('is the class’s own, else the active one, when none is asked for', async () => {
      const { service } = setup();
      const view = await service.read(PUPIL, admin);
      expect(view.year).toEqual({ id: 'y1', name: '2026/27', isActive: true });
      expect(view.years).toEqual([
        { id: 'y1', name: '2026/27', isActive: true },
        { id: 'y2', name: '2027/28', isActive: false },
      ]);
      expect(view.yearClass).toEqual({ id: 'c7a', name: '7A' });
      expect(view.classListsRefused).toBe(false);
    });

    it('is next year’s for a newcomer whose class is of next year, when none is asked for', async () => {
      const newcomer = { id: PUPIL, firstName: 'Ny', lastName: 'Elev', email: null, phone: null, isActive: true, invitedAt: null, adultDate: null,
        studentGroup: { id: 'c8a', name: '8A', academicYearId: 'y2', academicYear: { name: '2027/28', isActive: false, startDate: new Date('2027-08-16') } } };
      const { service } = setup({ pupil: newcomer });
      const view = await service.read(PUPIL, admin);
      expect(view.year).toMatchObject({ id: 'y2' });
      expect(view.yearClass).toEqual({ id: 'c8a', name: '8A' });
    });

    it('switches between the active, the following and the class’s own year, and no other', async () => {
      const { tx, service } = setup();
      tx['academicYear']!['findMany']!.mockResolvedValue([
        { id: 'y0', name: '2025/26', isActive: false, startDate: new Date('2025-08-18'), predecessorId: null },
        ...YEARS,
        { id: 'y3', name: '2028/29', isActive: false, startDate: new Date('2028-08-14'), predecessorId: 'y2' },
      ]);
      expect((await service.read(PUPIL, admin)).years.map((year) => year.id)).toEqual(['y1', 'y2']);
      await expect(service.read(PUPIL, admin, 'y0')).rejects.toMatchObject({ status: 404 });
    });

    it('offers the class’s own year when it is neither the active one nor the following, and shows it', async () => {
      const own = { id: 'y0', name: '2025/26', isActive: false, startDate: new Date('2025-08-18'), predecessorId: null };
      const { tx, service } = setup({
        pupil: { id: PUPIL, firstName: 'Ny', lastName: 'Elev', email: null, phone: null, isActive: true, invitedAt: null, adultDate: null,
          studentGroup: { id: 'c6a', name: '6A', academicYearId: 'y0', academicYear: own } },
      });
      tx['academicYear']!['findMany']!.mockResolvedValue([own, ...YEARS]);
      const view = await service.read(PUPIL, admin);
      expect(view.years.map((year) => year.id)).toEqual(['y0', 'y1', 'y2']);
      expect(view.year).toMatchObject({ id: 'y0' });
      expect(view.yearClass).toEqual({ id: 'c6a', name: '6A' });
    });

    it('hands on that a division is not asked about, and gives it no row', async () => {
      const mates = Array.from({ length: 8 }, (_, i) => `d0000000-0000-4000-8000-0000000001${10 + i}`);
      const { tx, service } = setup({
        teaching: [{ id: 'fr', name: 'Franska' }, { id: 'es', name: 'Spanska' }],
        posts: [{ studentGroupId: 'fr', blockId: 'b1', subjectId: 's-fr' }, { studentGroupId: 'es', blockId: 'b1', subjectId: 's-es' }],
        members: mates.slice(0, 5).map((studentId, i) => ({ studentGroupId: i < 3 ? 'es' : 'fr', studentId })),
      });
      tx['user']!['findMany']!.mockResolvedValue([PUPIL, ...mates].map((id) => ({ id, studentGroupId: 'c7a' })));
      const view = await service.read(PUPIL, admin);
      expect(view.divisions).toEqual([expect.objectContaining({ member: false, asked: false })]);
      expect(view.remaining.map((row) => row.code)).not.toContain('PARALLEL_GROUP');
    });

    it('is the one asked for, with the class the activation would leave the pupil in, and the register’s class beside it', async () => {
      projected();
      const { tx, service } = setup({
        halves: [{ id: 'h8', name: '8A-1' }],
        teaching: [{ id: 'es8', name: 'Spanska 8' }],
        members: [{ studentGroupId: 'es8', studentId: PUPIL }],
      });
      tx['user']!['findMany']!.mockImplementation(async (args: { where: { id?: unknown } }) =>
        args.where.id ? [{ id: PUPIL, studentGroupId: 'c7a' }] : [],
      );
      const view = await service.read(PUPIL, admin, 'y2');
      expect(view.placement).toMatchObject({ classId: 'c7a', className: '7A', isActive: true });
      expect(view.year).toEqual({ id: 'y2', name: '2027/28', isActive: false });
      expect(view.yearClass).toEqual({ id: 'c8a', name: '8A' });
      expect(view.halves).toEqual([{ id: 'h8', name: '8A-1' }]);
      expect(view.remaining).toContainEqual({ code: 'NO_HALF', area: 'PLANERING', groups: ['8A-1'] });
      // The memberships are the asked year's, and the consent lists the class's the pupil is in today.
      expect(tx['studentGroupMember']!['findMany']!.mock.calls.at(-1)![0].where).toEqual({ studentId: PUPIL, studentGroup: { academicYearId: 'y2' } });
      expect(tx['consentList']!['findMany']!.mock.calls[0]![0].where).toMatchObject({ studentGroupId: 'c7a' });
    });

    it('says a year whose class lists cannot be counted yet, and answers the rest', async () => {
      jest.spyOn(rosters, 'rostersOfYear').mockRejectedValue(rosters.notActivated('2027/28', '2026/27'));
      const { service } = setup({ halves: [{ id: 'h1', name: '7A-1' }], links: [LINK] });
      const view = await service.read(PUPIL, admin, 'y2');
      expect(view).toMatchObject({ classListsRefused: true, yearClass: null, halves: [], divisions: [] });
      expect(view.guardians).toHaveLength(1);
      expect(view.remaining.map((row) => row.code)).toEqual(['PUPIL_NOT_INVITED', 'GUARDIAN_NOT_INVITED']);
    });

    it('lets every other refusal of that reading through', async () => {
      jest.spyOn(rosters, 'rostersOfYear').mockRejectedValue(new Error('databasen'));
      const { service } = setup();
      await expect(service.read(PUPIL, admin, 'y2')).rejects.toThrow('databasen');
    });

    it('answers 404 for a year the page does not switch between', async () => {
      const { tx, service } = setup();
      await expect(service.read(PUPIL, admin, 'y9')).rejects.toMatchObject({ status: 404 });
      expect(reads(tx)).toEqual([]);
    });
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
    // An answer that has been taken back is no answer: the pupil it belonged to is still to be asked.
    expect(tx['consentEntry']!['findMany']!.mock.calls[0]![0].where).toEqual({ schoolId: 'school-1', studentId: PUPIL, listId: { in: expect.any(Array) }, retractedAt: null });
  });

  it('is read in the läslogg as the pupil and their guardians, and the pupil as a group’s', async () => {
    const { tx, service } = setup({ links: [LINK] });
    const view = await service.read(PUPIL, admin);
    expect(view.guardians).toEqual([
      { linkId: 'l1', guardianId: GUARDIAN, firstName: 'Vera', lastName: 'Vik', email: 'vera@example.com', phone: null, invitedAt: null, isActive: true },
    ]);
    expect(reads(tx)).toEqual([
      ['PEOPLE', [PUPIL, GUARDIAN]],
      ['GUARDIANS', [PUPIL, GUARDIAN]],
      ['ROSTER', [PUPIL]],
    ]);
  });
});
