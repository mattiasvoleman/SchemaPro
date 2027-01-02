import { remainingOf, type OnboardingFacts, type OnboardingGuardian } from './pupil-onboarding';

const guardian = (over: Partial<OnboardingGuardian> = {}): OnboardingGuardian => ({
  linkId: 'l1',
  guardianId: 'g1',
  firstName: 'Vera',
  lastName: 'Vik',
  email: 'vera@example.com',
  phone: null,
  invitedAt: '2027-01-01T08:00:00.000Z',
  isActive: true,
  ...over,
});

/** A pupil with nothing left to do, until a test takes something away. */
function done(over: Partial<Omit<OnboardingFacts, 'pupil'>> & { pupil?: Partial<OnboardingFacts['pupil']> } = {}): OnboardingFacts {
  const { pupil, ...rest } = over;
  return {
    pupil: {
      id: 'p1',
      firstName: 'Elsa',
      lastName: 'Ek',
      email: 'elsa@example.com',
      phone: null,
      isActive: true,
      invitedAt: '2027-01-01T08:00:00.000Z',
      adultFrom: null,
      ofAge: null,
      ...pupil,
    },
    placement: { classId: 'c7a', className: '7A', academicYearId: 'y1', academicYearName: '2026/27', isActive: true, starts: null },
    start: null,
    year: { id: 'y1', name: '2026/27', isActive: true },
    years: [{ id: 'y1', name: '2026/27', isActive: true }],
    yearClass: { id: 'c7a', name: '7A' },
    classListsRefused: false,
    guardians: [guardian()],
    halves: [],
    halfId: null,
    groups: [],
    divisions: [],
    consents: [],
    ...rest,
  };
}
const codes = (facts: OnboardingFacts) => remainingOf(facts).map((row) => `${row.code}:${row.area}`);

describe('what is left to do for a pupil', () => {
  it('is nothing for a pupil with a class, a guardian and both invited', () => {
    expect(remainingOf(done())).toEqual([]);
  });

  it('asks for a class', () => {
    expect(codes(done({ placement: null }))).toEqual(['NO_CLASS:PERSONAL']);
  });

  it('asks for none of a pupil whose start is planned into one', () => {
    expect(codes(done({ placement: null, start: { date: '2027-03-15', classId: 'c7b', className: '7B' } }))).toEqual([]);
  });

  it('asks for a guardian of a pupil under age, and of one whose age is not known, and not of one of age', () => {
    expect(codes(done({ guardians: [] }))).toEqual(['NO_GUARDIAN:PERSONAL']);
    expect(codes(done({ guardians: [], pupil: { adultFrom: '2030-01-01', ofAge: false } }))).toEqual(['NO_GUARDIAN:PERSONAL']);
    expect(codes(done({ guardians: [], pupil: { adultFrom: '2026-01-01', ofAge: true } }))).toEqual([]);
  });

  it('asks for a guardian where nobody linked is still there, and says that one has left', () => {
    expect(remainingOf(done({ guardians: [] }))).toEqual([{ code: 'NO_GUARDIAN', area: 'PERSONAL', ended: false }]);
    expect(remainingOf(done({ guardians: [guardian({ isActive: false })] }))).toEqual([{ code: 'NO_GUARDIAN', area: 'PERSONAL', ended: true }]);
    expect(remainingOf(done({ guardians: [guardian({ isActive: false }), guardian({ linkId: 'l2', guardianId: 'g2' })] }))).toEqual([]);
  });

  it('asks for a half where the class has halves, by their names, and not once the pupil is in one', () => {
    const halves = [
      { id: 'h1', name: '7A-1' },
      { id: 'h2', name: '7A-2' },
    ];
    expect(remainingOf(done({ halves }))).toEqual([{ code: 'NO_HALF', area: 'PLANERING', groups: ['7A-1', '7A-2'] }]);
    expect(remainingOf(done({ halves, halfId: 'h2' }))).toEqual([]);
  });

  it('asks about each division the pupil is in no group of, by the names of its groups, and about none that is not asked', () => {
    const divisions = [
      { key: 'f,s', groups: [{ id: 'f', name: 'Franska 7' }, { id: 's', name: 'Spanska 7' }], member: false, asked: true },
      { key: 'a,b', groups: [{ id: 'a', name: 'Slöjd 1' }, { id: 'b', name: 'Slöjd 2' }], member: true, asked: true },
      // Many of the class are outside it: how the school has set it up.
      { key: 'm,n', groups: [{ id: 'm', name: 'Arabiska' }, { id: 'n', name: 'Somaliska' }], member: false, asked: false },
    ];
    expect(remainingOf(done({ divisions }))).toEqual([{ code: 'PARALLEL_GROUP', area: 'PLANERING', key: 'f,s', groups: ['Franska 7', 'Spanska 7'] }]);
  });

  it('asks for the invitations that are not sent, to those with an address who are still there', () => {
    expect(codes(done({ pupil: { invitedAt: null } }))).toEqual(['PUPIL_NOT_INVITED:PERSONAL']);
    expect(codes(done({ pupil: { invitedAt: null, email: null } }))).toEqual([]);
    const guardians = [
      guardian({ guardianId: 'g1', invitedAt: null }),
      guardian({ linkId: 'l2', guardianId: 'g2', invitedAt: null, email: null }),
      guardian({ linkId: 'l3', guardianId: 'g3', invitedAt: null, isActive: false }),
    ];
    expect(remainingOf(done({ guardians }))).toEqual([{ code: 'GUARDIAN_NOT_INVITED', area: 'PERSONAL', guardianId: 'g1', name: 'Vera Vik' }]);
  });

  it('asks for the consents nobody has asked for, list by list; of a pupil of age it says they are not written down', () => {
    const consents = [{ listId: 'k1', title: 'Foto' }];
    expect(remainingOf(done({ consents }))).toEqual([{ code: 'CONSENT_NOT_ASKED', area: 'DRIFT', listId: 'k1', title: 'Foto' }]);
    expect(remainingOf(done({ consents, pupil: { adultFrom: '2026-01-01', ofAge: true } }))).toEqual([
      { code: 'CONSENT_NOT_RECORDED', area: 'DRIFT', listId: 'k1', title: 'Foto' },
    ]);
  });

  it('asks nothing for a pupil who has left', () => {
    expect(remainingOf(done({ placement: null, guardians: [], pupil: { isActive: false, invitedAt: null } }))).toEqual([]);
  });
});
