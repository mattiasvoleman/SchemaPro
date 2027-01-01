import type { FetchedRoster } from './fetch-plan';
import { brakeTripped, computeDiff, pickEmail, type LocalSlice, type LocalUnit, type LocalUser, type ProposedChange } from './diff';
import type { S1Duty, S1Group, S1Person } from './s1';

const TODAY = '2026-10-10';
const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER_ORG = 'aaaaaaaa-0000-4000-8000-000000000002';
const YEAR = 'a0000000-0000-4000-8000-000000000001';
const NEXT_YEAR = 'a0000000-0000-4000-8000-000000000002';

let seq = 0;
const ext = (n: number) => `e${String(n).padStart(7, '0')}-0000-4000-8000-000000000000`;
const loc = (n: number) => `10${String(n).padStart(6, '0')}-0000-4000-8000-000000000000`;

function pupil(id: string, given: string, family: string, email: string, patch: Partial<S1Person> = {}): S1Person {
  return {
    id,
    givenName: given,
    middleName: null,
    familyName: family,
    eduPersonPrincipalNames: [],
    securityMarking: 'Ingen',
    personStatus: 'Aktiv',
    emails: [{ value: email, type: 'Skola elev' }],
    enrolments: [{ organisationId: ORG, schoolYear: 7, schoolType: 'GR', startDate: '2026-08-15', endDate: null, cancelled: false }],
    responsibles: [],
    modified: null,
    adultFrom: null,
    birthDateUnusable: false,
    ...patch,
  };
}

function adult(id: string, given: string, family: string, email: string, type: 'Privat' | 'Skola personal', patch: Partial<S1Person> = {}): S1Person {
  return {
    id,
    givenName: given,
    middleName: null,
    familyName: family,
    eduPersonPrincipalNames: [],
    securityMarking: 'Ingen',
    personStatus: 'Aktiv',
    emails: [{ value: email, type }],
    enrolments: [],
    responsibles: [],
    modified: null,
    adultFrom: null,
    birthDateUnusable: false,
    ...patch,
  };
}

function duty(id: string, personId: string, dutyRole: S1Duty['dutyRole'] = 'Lärare', patch: Partial<S1Duty> = {}): S1Duty {
  return { id, personId, organisationId: ORG, dutyRole, startDate: '2026-08-01', endDate: null, ...patch };
}

function group(id: string, name: string, type: 'Klass' | 'Undervisning', members: string[], patch: Partial<S1Group> = {}): S1Group {
  return {
    id,
    displayName: name,
    startDate: '2026-08-15',
    endDate: '2027-06-10',
    groupType: type,
    organisationId: ORG,
    memberships: members.map((personId) => ({ personId, personSecurityMarking: null, startDate: '2026-08-15', endDate: null })),
    ...patch,
  };
}

function roster(patch: Partial<FetchedRoster> & { people?: S1Person[] } = {}): FetchedRoster {
  const people = patch.people ?? [];
  const persons = new Map(people.map((p) => [p.id, p]));
  return {
    mode: 'FULL',
    incrementalUnsupported: false,
    organisations: [{ id: ORG, displayName: 'Ekskolan', organisationType: 'Skolenhet', schoolUnitCode: '12345678', schoolTypes: ['GR'] }],
    persons,
    enrolmentIds: new Set(people.filter((p) => p.enrolments.length > 0).map((p) => p.id)),
    dutyPersonIds: new Set(),
    responsibleIds: new Set(),
    groups: [],
    duties: [],
    deleted: null,
    invalid: [],
    lookup: { refused: false, unresolved: 0 },
    ...patch,
  };
}

function user(n: number, patch: Partial<LocalUser> = {}): LocalUser {
  return {
    id: loc(n),
    role: 'STUDENT',
    firstName: 'Förnamn',
    lastName: 'Efternamn',
    email: `user${n}@skola.se`,
    isActive: true,
    studentGroupId: null,
    ss12000Id: null,
    invited: false,
    updatedAt: new Date('2026-09-01T00:00:00Z'),
    adultFrom: null,
    adultFromRegister: false,
    deactivatedBySync: false,
    ...patch,
  };
}

/** The source's skolenhet, linked and as the source has it: no ORGANISATION change unless a test makes one. */
const UNIT = '20000000-0000-4000-8000-0000000000a1';
const linkedUnit = (patch: Partial<LocalUnit> = {}): LocalUnit => ({
  id: UNIT, name: 'Ekskolan', code: '12345678', schoolTypes: ['GR'], gradeFrom: 0, gradeTo: 9, ss12000Id: ORG,
  updatedAt: new Date('2026-09-01T00:00:00Z'), ...patch,
});

function slice(patch: Partial<LocalSlice> = {}): LocalSlice {
  return {
    schoolName: 'Ekskolan',
    units: [linkedUnit()],
    users: [],
    groups: [],
    teachingMembers: [],
    guardianLinks: [],
    dutyLinks: [],
    years: [
      { id: YEAR, startDate: '2026-08-01', endDate: '2027-07-31', isActive: true },
      { id: NEXT_YEAR, startDate: '2027-08-01', endDate: '2028-07-31', isActive: false },
    ],
    lastAppliedAt: null,
    ...patch,
  };
}

const diff = (r: FetchedRoster, l: LocalSlice) => computeDiff({ roster: r, local: l, today: TODAY, organisationIds: [ORG] });
const only = (changes: ProposedChange[], entity: string, op?: string) => changes.filter((c) => c.entity === entity && (!op || c.op === op));
const codes = (changes: ProposedChange[]) => changes.map((c) => c.conflictCode).filter(Boolean);

beforeEach(() => {
  seq = 0;
  void seq;
});

describe('computeDiff: persons', () => {
  it('CREATEs an unknown pupil as a catalogue row proposal, selected, never automatic', () => {
    const result = diff(roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'Ella@Skola.se')] }), slice());
    expect(result.changes).toEqual([
      expect.objectContaining({
        entity: 'PERSON',
        op: 'CREATE',
        externalId: ext(1),
        after: expect.objectContaining({ role: 'STUDENT', firstName: 'Ella', lastName: 'Ek', email: 'ella@skola.se' }),
        selected: true,
        autoApplicable: false,
      }),
    ]);
  });

  it('LINKs by email only to exactly one ACTIVE row with the same role, and proposes the name update beside it', () => {
    const local = slice({ users: [user(1, { email: 'ELLA@skola.se', firstName: 'Elle' })] });
    const result = diff(roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se')] }), local);
    expect(only(result.changes, 'PERSON', 'LINK')).toEqual([expect.objectContaining({ localId: loc(1), externalId: ext(1), selected: true, autoApplicable: false })]);
    expect(only(result.changes, 'PERSON', 'UPDATE')).toHaveLength(1);
  });

  it('refuses a LINK across roles (PERSON_ROLE_MISMATCH)', () => {
    const local = slice({ users: [user(1, { email: 'ella@skola.se', role: 'GUARDIAN' })] });
    const result = diff(roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se')] }), local);
    expect(result.changes).toEqual([expect.objectContaining({ op: 'CONFLICT', conflictCode: 'PERSON_ROLE_MISMATCH', selected: false })]);
  });

  it('calls two source persons claiming one address PERSON_AMBIGUOUS_MATCH against a local row, PERSON_EMAIL_TAKEN otherwise', () => {
    const people = [
      adult(ext(10), 'Gun', 'Ek', 'hem@ek.se', 'Privat'),
      adult(ext(11), 'Per', 'Ek', 'hem@ek.se', 'Privat'),
      pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se', { responsibles: [{ personId: ext(10), securityMarking: null, relationType: 'Vårdnadshavare' }, { personId: ext(11), securityMarking: null, relationType: 'Vårdnadshavare' }] }),
    ];
    const withLocal = diff(roster({ people }), slice({ users: [user(1, { email: 'hem@ek.se', role: 'GUARDIAN' })] }));
    expect(codes(only(withLocal.changes, 'PERSON', 'CONFLICT'))).toEqual(['PERSON_AMBIGUOUS_MATCH', 'PERSON_AMBIGUOUS_MATCH']);
    const fresh = diff(roster({ people }), slice());
    expect(codes(only(fresh.changes, 'PERSON', 'CONFLICT'))).toEqual(['PERSON_EMAIL_TAKEN', 'PERSON_EMAIL_TAKEN']);
    expect(only(fresh.changes, 'PERSON', 'CREATE').map((c) => c.externalId)).toEqual([ext(1)]);
  });

  it('proposes a deselected RELINK when only a DEACTIVATED row has the address (PERSON_MATCHES_INACTIVE)', () => {
    const local = slice({ users: [user(1, { email: 'ella@skola.se', isActive: false })] });
    const result = diff(roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se')] }), local);
    expect(result.changes).toEqual([expect.objectContaining({ op: 'RELINK', conflictCode: 'PERSON_MATCHES_INACTIVE', selected: false, autoApplicable: false })]);
  });

  it('calls an address held by a row linked to another source id PERSON_EMAIL_TAKEN', () => {
    const local = slice({ users: [user(1, { email: 'ella@skola.se', ss12000Id: ext(99) })] });
    const result = diff(roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se')] }), local);
    expect(codes(result.changes)).toContain('PERSON_EMAIL_TAKEN');
  });

  it('answers PERSON_NO_EMAIL when the role has no address of its type and no EPPN to fall back on', () => {
    const p = pupil(ext(1), 'Ella', 'Ek', 'x@y.se', { emails: [{ value: 'privat@hem.se', type: 'Privat' }] });
    expect(codes(diff(roster({ people: [p] }), slice()).changes)).toEqual(['PERSON_NO_EMAIL']);
    const withEppn = { ...p, eduPersonPrincipalNames: ['ella.ek@skola.se'] };
    expect(diff(roster({ people: [withEppn] }), slice()).changes[0]).toMatchObject({ op: 'CREATE', after: { email: 'ella.ek@skola.se' } });
  });

  it('picks the email by role per S1 Email.type, and never an EPPN for a guardian', () => {
    const p = adult(ext(1), 'A', 'B', 'personal@skola.se', 'Skola personal', { eduPersonPrincipalNames: ['eppn@skola.se'] });
    expect(pickEmail(p, 'TEACHER')).toBe('personal@skola.se');
    expect(pickEmail(p, 'GUARDIAN')).toBeNull();
  });

  it('updates names of a linked person (automatic), and an email change never automatically', () => {
    const local = slice({ users: [user(1, { ss12000Id: ext(1), firstName: 'Elle', lastName: 'Ek', email: 'old@skola.se' })] });
    const result = diff(roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'new@skola.se')] }), local);
    const updates = only(result.changes, 'PERSON', 'UPDATE');
    expect(updates).toEqual([
      expect.objectContaining({ after: expect.objectContaining({ firstName: 'Ella' }), selected: true, autoApplicable: true }),
      expect.objectContaining({ after: { email: 'new@skola.se' }, selected: true, autoApplicable: false }),
    ]);
  });

  // The day a pupil is of age (K6b, PupilAdultDates): the register's, where it gives a birth date.
  it('puts the day of age on a new pupil, and on nobody else', () => {
    const result = diff(roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se', { adultFrom: '2028-05-17' })] }), slice());
    expect(only(result.changes, 'PERSON', 'CREATE')[0]!.after).toMatchObject({ adultFrom: '2028-05-17' });
    const without = diff(roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se')] }), slice());
    expect(only(without.changes, 'PERSON', 'CREATE')[0]!.after).not.toHaveProperty('adultFrom');
  });

  const linkedWith = (adultFrom: string | null, adultFromRegister = false) =>
    slice({ users: [user(1, { ss12000Id: ext(1), firstName: 'Ella', lastName: 'Ek', email: 'ella@skola.se', adultFrom, adultFromRegister })] });
  const registerSays = (patch: Partial<S1Person>) => roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se', patch)] });

  it.each([
    ['a pupil with no day is given the register’s', null, false],
    ['a day that came from the register moves with it', '2027-01-01', true],
  ])('by itself: %s', (_label, current, fromRegister) => {
    expect(diff(registerSays({ adultFrom: '2028-05-17' }), linkedWith(current, fromRegister)).changes).toEqual([
      expect.objectContaining({ op: 'UPDATE', localId: loc(1), before: { adultFrom: current }, after: { adultFrom: '2028-05-17' }, selected: true, autoApplicable: true, conflictCode: null }),
    ]);
  });

  it('lets a day set by hand stand, proposes the register’s deselected, and changes nothing where the register agrees or says nothing', () => {
    expect(diff(registerSays({ adultFrom: '2028-05-17' }), linkedWith('2027-01-01')).changes).toEqual([
      expect.objectContaining({
        op: 'UPDATE', localId: loc(1), before: { adultFrom: '2027-01-01' }, after: { adultFrom: '2028-05-17' },
        conflictCode: 'PERSON_ADULT_DATE_SET_BY_HAND', selected: false, autoApplicable: false,
      }),
    ]);
    expect(diff(registerSays({ adultFrom: '2028-05-17' }), linkedWith('2028-05-17')).changes).toEqual([]);
    expect(diff(registerSays({}), linkedWith('2027-01-01')).changes).toEqual([]);
    expect(diff(registerSays({}), linkedWith('2027-01-01', true)).changes).toEqual([]);
  });

  it('says a birth date no pupil can have, for a pupil with no day alone, and writes nothing from it', () => {
    const unusable = registerSays({ birthDateUnusable: true });
    expect(diff(unusable, linkedWith(null)).changes).toEqual([
      expect.objectContaining({ op: 'INFO', localId: loc(1), conflictCode: 'PERSON_BIRTH_DATE_UNUSABLE', after: { firstName: 'Ella', lastName: 'Ek' }, selected: false, autoApplicable: false }),
    ]);
    expect(diff(unusable, linkedWith('2027-01-01')).changes).toEqual([]);
    expect(diff(unusable, linkedWith('2027-01-01', true)).changes).toEqual([]);
    const fresh = diff(unusable, slice()).changes;
    expect(fresh.map((change) => [change.op, change.conflictCode, change.localId])).toEqual([['CREATE', null, null], ['INFO', 'PERSON_BIRTH_DATE_UNUSABLE', null]]);
  });

  it('writes the day of a pupil matched by address only if the link beside it is applied, and never on somebody who is no pupil', () => {
    const local = slice({ users: [user(1, { email: 'ella@skola.se', firstName: 'Ella', lastName: 'Ek' })] });
    const result = diff(roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se', { adultFrom: '2028-05-17' })] }), local);
    expect(only(result.changes, 'PERSON', 'UPDATE')).toEqual([expect.objectContaining({ localId: null, after: { adultFrom: '2028-05-17' }, autoApplicable: false })]);
    const guardian = slice({ users: [user(1, { ss12000Id: ext(10), role: 'GUARDIAN', firstName: 'Gun', lastName: 'Ek', email: 'gun@hem.se' })] });
    const people = [adult(ext(10), 'Gun', 'Ek', 'gun@hem.se', 'Privat', { adultFrom: '1998-01-01' }), pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se', { responsibles: [{ personId: ext(10), securityMarking: null, relationType: 'Vårdnadshavare' }] })];
    expect(only(diff(roster({ people }), guardian).changes, 'PERSON', 'UPDATE')).toEqual([]);
  });

  it('holds an email change of an INVITED person for the admin (PERSON_EMAIL_CHANGE_INVITED, deselected)', () => {
    const local = slice({ users: [user(1, { ss12000Id: ext(1), firstName: 'Ella', lastName: 'Ek', email: 'old@skola.se', invited: true })] });
    const result = diff(roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'new@skola.se')] }), local);
    expect(result.changes).toEqual([expect.objectContaining({ op: 'UPDATE', conflictCode: 'PERSON_EMAIL_CHANGE_INVITED', selected: false, autoApplicable: false })]);
  });

  it('lets a local edit since the last apply win over the source (LOCAL_EDIT_SINCE_LAST_SYNC)', () => {
    const local = slice({
      lastAppliedAt: new Date('2026-10-01T00:00:00Z'),
      users: [user(1, { ss12000Id: ext(1), firstName: 'Ellen', lastName: 'Ek', email: 'ella@skola.se', updatedAt: new Date('2026-10-05T00:00:00Z') })],
    });
    const result = diff(roster({ people: [pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se')] }), local);
    expect(result.changes).toEqual([expect.objectContaining({ op: 'UPDATE', conflictCode: 'LOCAL_EDIT_SINCE_LAST_SYNC', selected: false, autoApplicable: false })]);
  });

  it('never updates, moves or deactivates a SCHOOL_ADMIN, and only links one (PERSON_ADMIN_UNTOUCHED)', () => {
    const teacherDuty = duty(ext(50), ext(5));
    const linked = slice({ users: [user(5, { role: 'SCHOOL_ADMIN', ss12000Id: ext(5), firstName: 'Old', email: 'rektor@skola.se' })] });
    expect(diff(roster({ people: [adult(ext(5), 'Ny', 'Rektor', 'rektor@skola.se', 'Skola personal')], duties: [teacherDuty] }), linked).changes.filter((c) => c.entity === 'PERSON')).toEqual([]);
    expect(diff(roster({ people: [] }), linked).changes).toEqual([]);
    const unlinked = slice({ users: [user(5, { role: 'SCHOOL_ADMIN', email: 'rektor@skola.se' })] });
    const result = diff(roster({ people: [adult(ext(5), 'Ny', 'Rektor', 'rektor@skola.se', 'Skola personal')], duties: [teacherDuty] }), unlinked);
    expect(only(result.changes, 'PERSON')).toEqual([expect.objectContaining({ op: 'LINK', conflictCode: 'PERSON_ADMIN_UNTOUCHED', selected: true })]);
  });

  it('derives TEACHER from an active Lärare duty, holds assistant roles for review and other roles out', () => {
    const people = [
      adult(ext(1), 'L', 'Ä', 'larare@skola.se', 'Skola personal'),
      adult(ext(2), 'A', 'S', 'assistent@skola.se', 'Skola personal'),
      adult(ext(3), 'K', 'U', 'kurator@skola.se', 'Skola personal'),
    ];
    const duties = [duty(ext(51), ext(1), 'Förstelärare'), duty(ext(52), ext(2), 'Lärarassistent'), duty(ext(53), ext(3), 'Kurator')];
    const creates = only(diff(roster({ people, duties }), slice()).changes, 'PERSON', 'CREATE');
    expect(creates.map((c) => [c.externalId, c.after?.['role'], c.conflictCode, c.selected])).toEqual([
      [ext(1), 'TEACHER', null, true],
      [ext(2), 'TEACHER', 'DUTY_ROLE_REVIEW', false],
      [ext(3), 'TEACHER', 'DUTY_NON_TEACHING_ROLE', false],
    ]);
  });

  it('calls a teacher who is also a parent here PERSON_MULTIPLE_ROLES and deselects the create', () => {
    const people = [
      adult(ext(1), 'T', 'P', 'tp@skola.se', 'Skola personal'),
      pupil(ext(2), 'Barn', 'P', 'barn@skola.se', { responsibles: [{ personId: ext(1), securityMarking: null, relationType: 'Vårdnadshavare' }] }),
    ];
    const result = diff(roster({ people, duties: [duty(ext(51), ext(1))] }), slice());
    expect(only(result.changes, 'PERSON', 'CREATE').find((c) => c.externalId === ext(1))).toMatchObject({
      conflictCode: 'PERSON_MULTIPLE_ROLES',
      selected: false,
      after: expect.objectContaining({ role: 'TEACHER' }),
    });
  });

  it('deselects and never auto-applies ANY change touching a protected identity, and never says which protection', () => {
    const p = pupil(ext(1), 'Skyddad', 'Person', 'sp@skola.se', { securityMarking: 'Skyddad folkbokföring' });
    const result = diff(roster({ people: [p] }), slice({ users: [user(1, { ss12000Id: ext(1), firstName: 'X', email: 'sp@skola.se' })] }));
    const held = result.changes.filter((change) => change.entity !== 'PROTECTION');
    expect(held.length).toBeGreaterThan(0);
    for (const change of held) {
      expect(change).toMatchObject({ selected: false, autoApplicable: false, protectedIdentity: true });
    }
    // The mark itself is the one change about them that is made, and made at night.
    expect(only(result.changes, 'PROTECTION')).toEqual([
      expect.objectContaining({ op: 'ADD', selected: true, autoApplicable: true, protectedIdentity: false }),
    ]);
    for (const change of result.changes) expect(JSON.stringify(change)).not.toMatch(/Skyddad folkbokföring|Sekretessmarkering/);
  });

  it('protects a guardian marked on the pupil\'s PersonReference, too', () => {
    const people = [
      adult(ext(10), 'G', 'H', 'g@hem.se', 'Privat'),
      pupil(ext(1), 'B', 'H', 'b@skola.se', { responsibles: [{ personId: ext(10), securityMarking: 'Sekretessmarkering', relationType: 'Vårdnadshavare' }] }),
    ];
    const result = diff(roster({ people }), slice());
    expect(only(result.changes, 'PERSON', 'CREATE').find((c) => c.externalId === ext(10))).toMatchObject({ protectedIdentity: true, selected: false });
  });

  it('lists a pupil whose enrolment starts after T as PERSON_NOT_YET_ENROLLED and creates nobody', () => {
    const p = pupil(ext(1), 'Ny', 'Elev', 'ny@skola.se', { enrolments: [{ organisationId: ORG, schoolYear: 7, schoolType: 'GR', startDate: '2026-11-01', endDate: null, cancelled: false }] });
    expect(diff(roster({ people: [p] }), slice()).changes).toEqual([expect.objectContaining({ op: 'INFO', conflictCode: 'PERSON_NOT_YET_ENROLLED' })]);
  });

  it('ignores enrolments at another organisation and cancelled ones', () => {
    const elsewhere = pupil(ext(1), 'A', 'B', 'a@skola.se', { enrolments: [{ organisationId: OTHER_ORG, schoolYear: 7, schoolType: 'GR', startDate: '2026-08-01', endDate: null, cancelled: false }] });
    const cancelled = pupil(ext(2), 'C', 'D', 'c@skola.se', { enrolments: [{ organisationId: ORG, schoolYear: 7, schoolType: 'GR', startDate: '2026-08-01', endDate: null, cancelled: true }] });
    expect(diff(roster({ people: [elsewhere, cancelled] }), slice()).changes).toEqual([]);
  });
});

describe('computeDiff: the mark of a protected identity (20270107090000)', () => {
  const marked = (n: number, patch: Partial<S1Person> = {}) =>
    pupil(ext(n), 'Skyddad', `Elev${n}`, `s${n}@skola.se`, { securityMarking: 'Sekretessmarkering', ...patch });
  const linked = (n: number, patch: Partial<LocalUser> = {}) => user(n, { ss12000Id: ext(n), email: `s${n}@skola.se`, ...patch });

  describe('the register\'s kind (20270111090000)', () => {
    const changes = (people: S1Person[], local: Parameters<typeof slice>[0], mode: 'FULL' | 'INCREMENTAL' = 'FULL') =>
      only(diff(roster({ mode, people }), slice(local)).changes, 'PROTECTION');

    it('marks with the register\'s kind, the stronger where two places differ, and none for a marking not recognised', () => {
      expect(changes([marked(1, { securityMarking: 'Skyddad folkbokföring' })], { users: [linked(1)] })).toEqual([
        expect.objectContaining({ op: 'ADD', after: { personExternalId: ext(1), userLocalId: loc(1), kind: 'SKYDDAD_FOLKBOKFORING' } }),
      ]);
      // The guardian's own record says Sekretessmarkering, the pupil's reference to her Skyddad folkbokföring.
      const guardian = adult(ext(10), 'G', 'H', 'g@hem.se', 'Privat', { securityMarking: 'Sekretessmarkering' });
      const child = pupil(ext(1), 'B', 'H', 'b@skola.se', { responsibles: [{ personId: ext(10), securityMarking: 'Skyddad folkbokföring', relationType: 'Vårdnadshavare' }] });
      const both = changes([guardian, child], { users: [user(10, { ss12000Id: ext(10), role: 'GUARDIAN', email: 'g@hem.se' }), user(1, { ss12000Id: ext(1), email: 'b@skola.se' })] });
      expect(both).toEqual([expect.objectContaining({ op: 'ADD', after: expect.objectContaining({ personExternalId: ext(10), kind: 'SKYDDAD_FOLKBOKFORING' }) })]);
      // And the other way round: the weaker second does not understate the first.
      const weaker = pupil(ext(1), 'B', 'H', 'b@skola.se', { responsibles: [{ personId: ext(10), securityMarking: 'Sekretessmarkering', relationType: 'Vårdnadshavare' }] });
      const strong = adult(ext(10), 'G', 'H', 'g@hem.se', 'Privat', { securityMarking: 'Skyddad folkbokföring' });
      expect(changes([strong, weaker], { users: [user(10, { ss12000Id: ext(10), role: 'GUARDIAN', email: 'g@hem.se' }), user(1, { ss12000Id: ext(1), email: 'b@skola.se' })] }))
        .toEqual([expect.objectContaining({ after: expect.objectContaining({ kind: 'SKYDDAD_FOLKBOKFORING' }) })]);
      expect(changes([marked(1, { securityMarking: 'UNRECOGNISED' })], { users: [linked(1)] })).toEqual([
        expect.objectContaining({ op: 'ADD', selected: true, after: { personExternalId: ext(1), userLocalId: loc(1), kind: null } }),
      ]);
    });

    it('gives the sync\'s mark the register\'s kind when it differs, at night, also in an INCREMENTAL run', () => {
      for (const [held, mode] of [['SEKRETESSMARKERING', 'FULL'], [null, 'FULL'], [undefined, 'INCREMENTAL']] as const) {
        expect(changes([marked(1, { securityMarking: 'Skyddad folkbokföring' })], { users: [linked(1)], protections: [{ userId: loc(1), source: 'SS12000', kind: held }] }, mode)).toEqual([
          {
            entity: 'PROTECTION', op: 'UPDATE', externalId: null, localId: null,
            before: null, after: { personExternalId: ext(1), userLocalId: loc(1), kind: 'SKYDDAD_FOLKBOKFORING' },
            conflictCode: null, selected: true, autoApplicable: true, protectedIdentity: false,
          },
        ]);
      }
      // A marking no longer recognised: nothing passed on rather than the old kind.
      expect(changes([marked(1, { securityMarking: 'UNRECOGNISED' })], { users: [linked(1)], protections: [{ userId: loc(1), source: 'SS12000', kind: 'SEKRETESSMARKERING' }] }))
        .toEqual([expect.objectContaining({ op: 'UPDATE', after: expect.objectContaining({ kind: null }) })]);
      // The same kind: nothing. A mark by hand alone: the sync's ADD, never an UPDATE of the administrator's.
      expect(changes([marked(1)], { users: [linked(1)], protections: [{ userId: loc(1), source: 'SS12000', kind: 'SEKRETESSMARKERING' }] })).toEqual([]);
      expect(changes([marked(1)], { users: [linked(1)], protections: [{ userId: loc(1), source: 'MANUAL' }] })).toEqual([
        expect.objectContaining({ op: 'ADD', after: expect.objectContaining({ kind: 'SEKRETESSMARKERING' }) }),
      ]);
    });

    it('gives a mark made by address no kind: the row may be another person, and nothing is sent for it (review of #265, N3)', () => {
      // Maria Svensson, another pupil, holds the address the register gives the protected Anna Maria Svensson.
      const maria = user(1, { email: 's1@skola.se', firstName: 'Maria', lastName: 'Svensson' });
      const anna = marked(1, { givenName: 'Anna Maria', familyName: 'Svensson', securityMarking: 'Skyddad folkbokföring' });
      expect(changes([anna], { users: [maria] })).toEqual([
        expect.objectContaining({ op: 'ADD', selected: true, autoApplicable: true, after: expect.objectContaining({ userLocalId: loc(1), kind: null, byAddress: true }) }),
      ]);
      // Marked already: no kind is proposed for her, in any run; one she holds (written before) is taken off.
      expect(changes([anna], { users: [maria], protections: [{ userId: loc(1), source: 'SS12000', kind: null }] })).toEqual([]);
      expect(changes([anna], { users: [maria], protections: [{ userId: loc(1), source: 'SS12000', kind: null }] }, 'INCREMENTAL')).toEqual([]);
      for (const mode of ['FULL', 'INCREMENTAL'] as const) {
        expect(changes([anna], { users: [maria], protections: [{ userId: loc(1), source: 'SS12000', kind: 'SKYDDAD_FOLKBOKFORING' }] }, mode)).toEqual([
          expect.objectContaining({ op: 'UPDATE', selected: true, autoApplicable: true, after: expect.objectContaining({ userLocalId: loc(1), kind: null, byAddress: true }) }),
        ]);
      }
      // Two rows with the address: proposals with no kind either.
      const twins = [user(1, { email: 's1@skola.se' }), user(2, { email: 'S1@skola.se' })];
      expect(changes([marked(1, { securityMarking: 'Skyddad folkbokföring' })], { users: twins, protections: [{ userId: loc(2), source: 'SS12000', kind: null }] })).toEqual([
        expect.objectContaining({ op: 'ADD', after: expect.objectContaining({ userLocalId: loc(1), kind: null }), conflictCode: 'PROTECTION_ADDRESS_AMBIGUOUS' }),
      ]);
    });

    it('raises the kind in an INCREMENTAL run but lowers or takes it off only in a FULL one (review of #265, L1)', () => {
      const held = (kind: 'SEKRETESSMARKERING' | 'SKYDDAD_FOLKBOKFORING' | null) => ({ users: [linked(1)], protections: [{ userId: loc(1), source: 'SS12000' as const, kind }] });
      // Raised: any run.
      for (const mode of ['FULL', 'INCREMENTAL'] as const) {
        expect(changes([marked(1, { securityMarking: 'Skyddad folkbokföring' })], held('SEKRETESSMARKERING'), mode)).toEqual([
          expect.objectContaining({ op: 'UPDATE', after: expect.objectContaining({ kind: 'SKYDDAD_FOLKBOKFORING' }) }),
        ]);
      }
      // Lowered, or taken off for a marking not recognised: a FULL run alone.
      expect(changes([marked(1, { securityMarking: 'Sekretessmarkering' })], held('SKYDDAD_FOLKBOKFORING'), 'INCREMENTAL')).toEqual([]);
      expect(changes([marked(1, { securityMarking: 'UNRECOGNISED' })], held('SKYDDAD_FOLKBOKFORING'), 'INCREMENTAL')).toEqual([]);
      expect(changes([marked(1, { securityMarking: 'Sekretessmarkering' })], held('SKYDDAD_FOLKBOKFORING'), 'FULL')).toEqual([
        expect.objectContaining({ op: 'UPDATE', after: expect.objectContaining({ kind: 'SEKRETESSMARKERING' }) }),
      ]);
    });

    it('carries the kind on the CREATE, LINK and RELINK of a protected person, for the apply to mark them with it', () => {
      const result = diff(
        roster({ people: [marked(1, { securityMarking: 'Skyddad folkbokföring' }), marked(2), marked(3, { securityMarking: 'UNRECOGNISED' })] }),
        slice({ users: [user(2, { email: 's2@skola.se', firstName: 'Skyddad', lastName: 'Elev2', isActive: false })] }),
      );
      expect(only(result.changes, 'PERSON', 'CREATE').find((c) => c.externalId === ext(1))!.after).toMatchObject({ protectionKind: 'SKYDDAD_FOLKBOKFORING' });
      expect(only(result.changes, 'PERSON', 'RELINK')[0]!.after).toMatchObject({ protectionKind: 'SEKRETESSMARKERING' });
      expect(only(result.changes, 'PERSON', 'CREATE').find((c) => c.externalId === ext(3))!.after).not.toHaveProperty('protectionKind');
      const linkOnly = diff(roster({ people: [marked(2)] }), slice({ users: [user(2, { email: 's2@skola.se', firstName: 'Skyddad', lastName: 'Elev2' })] }));
      expect(only(linkOnly.changes, 'PERSON', 'LINK')[0]!.after).toMatchObject({ protectionKind: 'SEKRETESSMARKERING' });
      // An unprotected person's change carries nothing of it.
      const plain = diff(roster({ people: [pupil(ext(4), 'A', 'B', 'a@skola.se')] }), slice());
      expect(only(plain.changes, 'PERSON', 'CREATE')[0]!.after).not.toHaveProperty('protectionKind');
    });
  });

  it('marks a linked person the register protects and Rastra does not, naming them in the after alone', () => {
    const result = diff(roster({ people: [marked(1)] }), slice({ users: [linked(1)] }));
    expect(only(result.changes, 'PROTECTION')).toEqual([
      {
        entity: 'PROTECTION', op: 'ADD', externalId: null, localId: null,
        before: null, after: { personExternalId: ext(1), userLocalId: loc(1), kind: 'SEKRETESSMARKERING' },
        conflictCode: null, selected: true, autoApplicable: true, protectedIdentity: false,
      },
    ]);
    expect(result.counts['PROTECTION']).toEqual({ ADD: 1 });
  });

  it('proposes nothing for a person the sync has marked, and its own mark beside an administrator\'s', () => {
    const synced = diff(roster({ people: [marked(1)] }), slice({ users: [linked(1)], protections: [{ userId: loc(1), source: 'SS12000', kind: 'SEKRETESSMARKERING' }] }));
    expect(only(synced.changes, 'PROTECTION')).toEqual([]);
    // The administrator's mark is theirs to lift; the register's is recorded beside it.
    const byHand = diff(roster({ people: [marked(1)] }), slice({ users: [linked(1)], protections: [{ userId: loc(1), source: 'MANUAL' }] }));
    expect(only(byHand.changes, 'PROTECTION')).toEqual([expect.objectContaining({ op: 'ADD', selected: true, autoApplicable: true })]);
  });

  it('marks a person in Rastra but not linked, matched by address and name, whether or not the link is made (review of #263, M2)', () => {
    // Typed in by hand, read from a file or imported before the register protected her.
    const local = slice({ users: [user(1, { email: 's1@skola.se', firstName: 'Skyddad', lastName: 'Elev1' })] });
    const result = diff(roster({ people: [marked(1)] }), local);
    expect(only(result.changes, 'PERSON', 'LINK')).toEqual([expect.objectContaining({ localId: loc(1), selected: false, protectedIdentity: true })]);
    expect(only(result.changes, 'PROTECTION')).toEqual([
      {
        entity: 'PROTECTION', op: 'ADD', externalId: null, localId: null,
        before: null, after: { personExternalId: ext(1), userLocalId: loc(1), kind: null, byAddress: true, email: 's1@skola.se' },
        conflictCode: null, selected: true, autoApplicable: true, protectedIdentity: false,
      },
    ]);
    // Names compared as written, not as typed: case, spaces and Unicode form.
    const typed = slice({ users: [user(1, { email: 's1@skola.se', firstName: '  skyddad ', lastName: 'ELEV1' })] });
    expect(only(diff(roster({ people: [marked(1)] }), typed).changes, 'PROTECTION')).toEqual([expect.objectContaining({ autoApplicable: true })]);
    // A deactivated row the run proposes to RELINK, too.
    const inactive = diff(roster({ people: [marked(1)] }), slice({ users: [user(1, { email: 's1@skola.se', firstName: 'Skyddad', lastName: 'Elev1', isActive: false })] }));
    expect(only(inactive.changes, 'PROTECTION')).toEqual([expect.objectContaining({ op: 'ADD', autoApplicable: true, after: expect.objectContaining({ userLocalId: loc(1), byAddress: true }) })]);
    // Already marked by the sync: nothing more.
    const done = diff(roster({ people: [marked(1)] }), slice({ users: [user(1, { email: 's1@skola.se' })], protections: [{ userId: loc(1), source: 'SS12000', kind: null }] }));
    expect(only(done.changes, 'PROTECTION')).toEqual([]);
  });

  // The reviewer's 26 name variants (#263, round 3) and those that kill X3, X4 and X9: a local row
  // unlinked, sharing the address with a protected register person. AUTO: marked at night.
  const NAME_CASES: Array<[string, { first: string; last: string }, { given: string; middle?: string; family: string }, 'AUTO' | 'PROPOSED']> = [
    ['same', { first: 'Anna', last: 'Berg' }, { given: 'Anna', family: 'Berg' }, 'AUTO'],
    ['case: lower vs Title', { first: 'anna', last: 'berg' }, { given: 'Anna', family: 'Berg' }, 'AUTO'],
    ['case: UPPER vs Title', { first: 'ANNA', last: 'BERG' }, { given: 'Anna', family: 'Berg' }, 'AUTO'],
    ['Swedish letters, case: ÅSA/åsa', { first: 'ÅSA', last: 'STRÖM' }, { given: 'åsa', family: 'ström' }, 'AUTO'],
    ['accent: precomposed vs decomposed (NFC/NFD), X3', { first: 'José', last: 'García' }, { given: 'José', family: 'García' }, 'AUTO'],
    ['accent folded: Jose/José', { first: 'Jose', last: 'Garcia' }, { given: 'José', family: 'García' }, 'AUTO'],
    ['accent folded: Asa/Åsa', { first: 'Asa', last: 'Strom' }, { given: 'Åsa', family: 'Ström' }, 'AUTO'],
    ['accent only one name: Rene/René', { first: 'Rene', last: 'Dubois' }, { given: 'René', family: 'Dubois' }, 'AUTO'],
    ['hyphen vs space, first: Anna-Lena/Anna Lena', { first: 'Anna Lena', last: 'Berg' }, { given: 'Anna-Lena', family: 'Berg' }, 'AUTO'],
    ['hyphen vs space, first (reverse)', { first: 'Anna-Lena', last: 'Berg' }, { given: 'Anna Lena', family: 'Berg' }, 'AUTO'],
    ['double surname: space vs hyphen', { first: 'Anna', last: 'Berg Svensson' }, { given: 'Anna', family: 'Berg-Svensson' }, 'AUTO'],
    ['double surname: order swapped', { first: 'Anna', last: 'Svensson Berg' }, { given: 'Anna', family: 'Berg Svensson' }, 'AUTO'],
    ['double surname: only one half locally', { first: 'Anna', last: 'Berg' }, { given: 'Anna', family: 'Berg Svensson' }, 'AUTO'],
    ['spaces: leading/trailing/double', { first: '  Anna ', last: ' Berg  ' }, { given: 'Anna', family: 'Berg' }, 'AUTO'],
    ['spaces: inner double, X4', { first: 'Anna  Lena', last: 'Berg' }, { given: 'Anna Lena', family: 'Berg' }, 'AUTO'],
    ['spaces: NBSP and tab, X4', { first: 'Anna Lena', last: 'Berg\tSvensson' }, { given: 'Anna Lena', family: 'Berg Svensson' }, 'AUTO'],
    ['spaces: zero-width space inside', { first: 'An​na', last: 'Berg' }, { given: 'Anna', family: 'Berg' }, 'AUTO'],
    ['middle name in the first name locally', { first: 'Anna Maria', last: 'Berg' }, { given: 'Anna', middle: 'Maria', family: 'Berg' }, 'AUTO'],
    ['all given names locally, call name in register', { first: 'Karl Johan', last: 'Berg' }, { given: 'Karl', family: 'Berg' }, 'AUTO'],
    ['call name locally, all given names in register', { first: 'Johan', last: 'Berg' }, { given: 'Karl Johan', family: 'Berg' }, 'AUTO'],
    ['the middle name locally', { first: 'Maria', last: 'Berg' }, { given: 'Anna', middle: 'Maria', family: 'Berg' }, 'AUTO'],
    ['ß vs ss', { first: 'Anna', last: 'WEISS' }, { given: 'Anna', family: 'Weiß' }, 'AUTO'],
    ['compatibility ligature ﬁ', { first: 'Sofia', last: 'Berg' }, { given: 'Soﬁa', family: 'Berg' }, 'AUTO'],
    ["apostrophe: O'Brien/OBrien", { first: 'Sean', last: 'OBrien' }, { given: 'Sean', family: 'O’Brien' }, 'AUTO'],
    ['different person, identical name (namesake)', { first: 'Anna', last: 'Berg' }, { given: 'Anna', family: 'Berg' }, 'AUTO'],
    ['nickname', { first: 'Kalle', last: 'Berg' }, { given: 'Karl', family: 'Berg' }, 'PROPOSED'],
    ['one-letter typo', { first: 'Ana', last: 'Berg' }, { given: 'Anna', family: 'Berg' }, 'PROPOSED'],
    ['one-letter surname difference: Svenson/Svensson', { first: 'Anna', last: 'Svenson' }, { given: 'Anna', family: 'Svensson' }, 'PROPOSED'],
    ['first/last swapped locally', { first: 'Berg', last: 'Anna' }, { given: 'Anna', family: 'Berg' }, 'PROPOSED'],
    ['same given name, another family name, X9', { first: 'Anna', last: 'Lund' }, { given: 'Anna', family: 'Berg' }, 'PROPOSED'],
    ['another given name, same family name (a sibling)', { first: 'Erik', last: 'Berg' }, { given: 'Anna', family: 'Berg' }, 'PROPOSED'],
    ['an empty first name locally', { first: '', last: 'Berg' }, { given: 'Anna', family: 'Berg' }, 'PROPOSED'],
    // Round 4, L-a: one shared part is not enough, and a particle is no part.
    ['another given name beside a shared one', { first: 'Anna Maria', last: 'Berg' }, { given: 'Anna Lena', family: 'Berg' }, 'PROPOSED'],
    ['another family name beside a shared one', { first: 'Anna', last: 'Berg Lind' }, { given: 'Anna', family: 'Berg Svensson' }, 'PROPOSED'],
    ['a particle alone in common: van Berg/van Dijk', { first: 'Anna', last: 'van Berg' }, { given: 'Anna', family: 'van Dijk' }, 'PROPOSED'],
    ['particles alone in common: de la Cruz/de Souza', { first: 'Anna', last: 'de la Cruz' }, { given: 'Anna', family: 'de Souza' }, 'PROPOSED'],
    ['the particle left out locally: Dijk/van Dijk', { first: 'Anna', last: 'Dijk' }, { given: 'Anna', family: 'van Dijk' }, 'AUTO'],
    ['the particle left out in the register: af Klercker', { first: 'Anna', last: 'af Klercker' }, { given: 'Anna', family: 'Klercker' }, 'AUTO'],
    ['a name of a particle alone, the same', { first: 'Anna', last: 'Van' }, { given: 'Anna', family: 'Van' }, 'AUTO'],
    ['a name of a particle alone against one with more', { first: 'Anna', last: 'De' }, { given: 'Anna', family: 'De Souza' }, 'PROPOSED'],
  ];

  it.each(NAME_CASES)('compares names for a mark by address: %s (review of #263, N2 and round 4 L-a)', (_label, local, register, expected) => {
    const person = marked(1, { givenName: register.given, middleName: register.middle ?? null, familyName: register.family });
    const row = user(1, { email: 's1@skola.se', firstName: local.first, lastName: local.last });
    const [mark, ...rest] = only(diff(roster({ people: [person] }), slice({ users: [row] })).changes, 'PROTECTION');
    expect(rest).toEqual([]);
    expect(mark).toMatchObject(
      expected === 'AUTO'
        ? { op: 'ADD', selected: true, autoApplicable: true, conflictCode: null }
        : { op: 'ADD', selected: false, autoApplicable: false, conflictCode: 'PROTECTION_ADDRESS_NAME_DIFFERS' },
    );
  });

  it('proposes the mark deselected, with a code, when only the address agrees: addresses are reused (review of #263, N1)', () => {
    // Lisa holds the address the register now gives a protected pupil, Skyddad Elev1.
    const result = diff(roster({ people: [marked(1)] }), slice({ users: [user(1, { email: 's1@skola.se', firstName: 'Lisa', lastName: 'Lund' })] }));
    expect(only(result.changes, 'PROTECTION')).toEqual([
      expect.objectContaining({
        op: 'ADD', after: expect.objectContaining({ userLocalId: loc(1), byAddress: true }),
        conflictCode: 'PROTECTION_ADDRESS_NAME_DIFFERS', selected: false, autoApplicable: false,
      }),
    ]);
  });

  it('proposes the mark deselected on each of two rows sharing the address, and on no row of another role', () => {
    const two = slice({ users: [user(1, { email: 's1@skola.se' }), user(2, { email: 'S1@skola.se' })] });
    expect(only(diff(roster({ people: [marked(1)] }), two).changes, 'PROTECTION')).toEqual([
      expect.objectContaining({ op: 'ADD', after: expect.objectContaining({ userLocalId: loc(1) }), conflictCode: 'PROTECTION_ADDRESS_AMBIGUOUS', selected: false, autoApplicable: false }),
      expect.objectContaining({ op: 'ADD', after: expect.objectContaining({ userLocalId: loc(2) }), conflictCode: 'PROTECTION_ADDRESS_AMBIGUOUS', selected: false, autoApplicable: false }),
    ]);
    const teacher = slice({ users: [user(1, { email: 's1@skola.se', role: 'TEACHER' })] });
    expect(only(diff(roster({ people: [marked(1)] }), teacher).changes, 'PROTECTION')).toEqual([]);
  });

  it('proposes lifting, deselected, a mark made by address once no protected person has the address (review of #263, N1)', () => {
    // The address was corrected: Lisa's row is marked by the sync, unlinked, and nobody protected matches it.
    const corrected = diff(
      roster({ people: [marked(1, { emails: [{ value: 'ny@skola.se', type: 'Skola elev' }] })] }),
      slice({ users: [user(2, { email: 'lisa@skola.se', firstName: 'Lisa', lastName: 'Lund' })], protections: [{ userId: loc(2), source: 'SS12000', kind: null }] }),
    );
    expect(only(corrected.changes, 'PROTECTION')).toEqual([
      expect.objectContaining({
        op: 'END', after: { personExternalId: null, userLocalId: loc(2), byAddress: true },
        conflictCode: 'PROTECTION_ADDRESS_NO_LONGER_MATCHES', selected: false, autoApplicable: false,
      }),
    ]);
    // Still reached by a protected person's address: no lift; an INCREMENTAL run: no lift.
    const still = diff(roster({ people: [marked(2, { emails: [{ value: 'lisa@skola.se', type: 'Skola elev' }] })] }),
      slice({ users: [user(2, { email: 'lisa@skola.se', firstName: 'Lisa', lastName: 'Lund' })], protections: [{ userId: loc(2), source: 'SS12000', kind: null }] }));
    expect(only(still.changes, 'PROTECTION')).toEqual([]);
    const incremental = diff(
      roster({ mode: 'INCREMENTAL', people: [] }),
      slice({ users: [user(2, { email: 'lisa@skola.se' })], protections: [{ userId: loc(2), source: 'SS12000', kind: 'SEKRETESSMARKERING' }] }),
    );
    expect(only(incremental.changes, 'PROTECTION')).toEqual([]);
    // A mark by hand on an unlinked row is the administrator's: never proposed for lifting.
    const byHand = diff(roster({ people: [] }), slice({ users: [user(2, { email: 'lisa@skola.se' })], protections: [{ userId: loc(2), source: 'MANUAL' }] }));
    expect(only(byHand.changes, 'PROTECTION')).toEqual([]);
  });

  it('proposes lifting a mark the sync wrote when a FULL run reads "Ingen" for the person: never by default, never at night', () => {
    const result = diff(
      roster({ people: [pupil(ext(1), 'Ej', 'Skyddad', 's1@skola.se', { securityMarking: 'Ingen' })] }),
      slice({ users: [linked(1)], protections: [{ userId: loc(1), source: 'SS12000', kind: 'SEKRETESSMARKERING' }] }),
    );
    expect(only(result.changes, 'PROTECTION')).toEqual([
      expect.objectContaining({
        op: 'END', externalId: null, localId: null, after: { personExternalId: ext(1), userLocalId: loc(1) },
        selected: false, autoApplicable: false, protectedIdentity: false,
      }),
    ]);
  });

  it('proposes lifting the sync\'s own mark also where an administrator\'s stands beside it, which the lift leaves', () => {
    const result = diff(
      roster({ people: [pupil(ext(1), 'Ej', 'Skyddad', 's1@skola.se', { securityMarking: 'Ingen' })] }),
      slice({ users: [linked(1)], protections: [{ userId: loc(1), source: 'MANUAL' }, { userId: loc(1), source: 'SS12000', kind: 'SEKRETESSMARKERING' }] }),
    );
    expect(only(result.changes, 'PROTECTION').map((c) => c.op)).toEqual(['END']);
  });

  it('never lifts a mark an administrator set', () => {
    const result = diff(
      roster({ people: [pupil(ext(1), 'Ej', 'Skyddad', 's1@skola.se', { securityMarking: 'Ingen' })] }),
      slice({ users: [linked(1)], protections: [{ userId: loc(1), source: 'MANUAL' }] }),
    );
    expect(only(result.changes, 'PROTECTION')).toEqual([]);
  });

  it('lifts nothing on an absent marking, in an INCREMENTAL run, or while any reference still marks the person', () => {
    const marks = [{ userId: loc(1), source: 'SS12000' as const }];
    const absent = diff(roster({ people: [pupil(ext(1), 'A', 'B', 's1@skola.se', { securityMarking: null })] }), slice({ users: [linked(1)], protections: marks }));
    expect(only(absent.changes, 'PROTECTION')).toEqual([]);

    const incremental = diff(
      roster({ mode: 'INCREMENTAL', people: [pupil(ext(1), 'A', 'B', 's1@skola.se', { securityMarking: 'Ingen' })] }),
      slice({ users: [linked(1)], protections: marks }),
    );
    expect(only(incremental.changes, 'PROTECTION')).toEqual([]);

    // The guardian's own record says Ingen; the child's reference to them does not.
    const people = [
      adult(ext(10), 'G', 'H', 'g@hem.se', 'Privat', { securityMarking: 'Ingen' }),
      pupil(ext(1), 'B', 'H', 's1@skola.se', { responsibles: [{ personId: ext(10), securityMarking: 'Sekretessmarkering', relationType: 'Vårdnadshavare' }] }),
    ];
    const guardian = user(10, { ss12000Id: ext(10), role: 'GUARDIAN', email: 'g@hem.se' });
    const referenced = diff(roster({ people }), slice({ users: [linked(1), guardian], protections: [{ userId: loc(10), source: 'SS12000', kind: 'SEKRETESSMARKERING' }] }));
    expect(only(referenced.changes, 'PROTECTION')).toEqual([]);
  });

  it('lifts a linked guardian\'s mark when every reference to them says "Ingen", though their own record is never read', () => {
    const people = [
      pupil(ext(1), 'B', 'H', 's1@skola.se', { responsibles: [{ personId: ext(10), securityMarking: 'Ingen', relationType: 'Vårdnadshavare' }] }),
    ];
    const guardian = user(10, { ss12000Id: ext(10), role: 'GUARDIAN', email: 'g@hem.se' });
    const result = diff(roster({ people }), slice({ users: [linked(1), guardian], protections: [{ userId: loc(10), source: 'SS12000', kind: 'SEKRETESSMARKERING' }] }));
    expect(only(result.changes, 'PROTECTION').map((c) => [c.op, c.after?.['userLocalId']])).toEqual([['END', loc(10)]]);
  });

  it('proposes lifting the sync\'s mark on a row no longer linked only as an address mark that no longer matches', () => {
    // The row lost its link; the register says "Ingen" for the pupil it was, and no protected person has the address.
    const result = diff(
      roster({ people: [pupil(ext(1), 'A', 'B', 's1@skola.se', { securityMarking: 'Ingen' })] }),
      slice({ users: [user(1, { email: 's1@skola.se' })], protections: [{ userId: loc(1), source: 'SS12000', kind: 'SEKRETESSMARKERING' }] }),
    );
    expect(only(result.changes, 'PROTECTION')).toEqual([
      expect.objectContaining({ op: 'END', conflictCode: 'PROTECTION_ADDRESS_NO_LONGER_MATCHES', selected: false }),
    ]);
  });
});

describe('computeDiff: deactivation and reactivation', () => {
  it('deactivates a linked pupil a FULL run no longer finds (automatic), and a linked teacher only by hand', () => {
    const local = slice({
      users: [
        user(1, { ss12000Id: ext(1) }),
        user(2, { ss12000Id: ext(2), role: 'TEACHER' }),
        user(3, { ss12000Id: ext(3), role: 'GUARDIAN' }),
        user(4, {}),
      ],
    });
    const result = diff(roster({ people: [pupil(ext(9), 'Kvar', 'Elev', 'kvar@skola.se')], duties: [duty(ext(59), ext(8))] }), local);
    const off = only(result.changes, 'PERSON', 'DEACTIVATE');
    expect(off.map((c) => [c.localId, c.autoApplicable, c.after?.['reason']])).toEqual([
      [loc(1), true, 'ABSENT_FROM_SOURCE'],
      [loc(2), false, 'ABSENT_FROM_SOURCE'],
      [loc(3), true, 'NO_ACTIVE_CHILD'],
    ]);
  });

  it('never infers a deactivation from absence in an INCREMENTAL run, only from deletedEntities', () => {
    const local = slice({ users: [user(1, { ss12000Id: ext(1) }), user(2, { ss12000Id: ext(2) })] });
    const result = diff(roster({ mode: 'INCREMENTAL', people: [], deleted: { persons: [ext(2), ext(77)], groups: [ext(78)], duties: [] } }), local);
    expect(only(result.changes, 'PERSON', 'DEACTIVATE').map((c) => [c.localId, c.after?.['reason']])).toEqual([[loc(2), 'DELETED_AT_SOURCE']]);
    // An id nothing here is linked to is counted and ignored.
    expect(result.counts['deleted']).toEqual({ unlinkedPersons: 1, unlinkedGroups: 1, unlinkedDuties: 0 });
  });

  it('does not deactivate an id deletedEntities lists that the same run also returns (INFO)', () => {
    const local = slice({ users: [user(1, { ss12000Id: ext(1), firstName: 'Ella', lastName: 'Ek', email: 'ella@skola.se' })] });
    const result = diff(roster({ mode: 'INCREMENTAL', people: [pupil(ext(1), 'Ella', 'Ek', 'ella@skola.se')], deleted: { persons: [ext(1)], groups: [], duties: [] } }), local);
    expect(result.changes.map((c) => [c.op, c.conflictCode])).toEqual([['INFO', 'DELETED_BUT_RETURNED']]);
  });

  it('deactivates a pupil whose every enrolment here ended, and anyone Avliden or Utvandrad', () => {
    const ended = pupil(ext(1), 'A', 'B', 'a@skola.se', { enrolments: [{ organisationId: ORG, schoolYear: 9, schoolType: 'GR', startDate: '2024-08-15', endDate: '2026-06-10', cancelled: false }] });
    const gone = pupil(ext(2), 'C', 'D', 'c@skola.se', { personStatus: 'Utvandrad' });
    const local = slice({ users: [user(1, { ss12000Id: ext(1) }), user(2, { ss12000Id: ext(2) })] });
    const result = diff(roster({ mode: 'INCREMENTAL', people: [ended, gone] }), local);
    expect(only(result.changes, 'PERSON', 'DEACTIVATE').map((c) => c.after?.['reason'])).toEqual(['ENROLMENT_ENDED', 'PERSON_STATUS']);
  });

  it('never deactivates an unlinked person', () => {
    expect(diff(roster({ people: [] }), slice({ users: [user(1), user(2, { role: 'TEACHER' })] })).changes).toEqual([]);
  });

  it('REACTIVATEs only a person an applied sync deactivated; one an admin deactivated is PERSON_DEACTIVATED_LOCALLY', () => {
    const p = pupil(ext(1), 'Förnamn', 'Efternamn', 'user1@skola.se');
    const bySync = diff(roster({ people: [p] }), slice({ users: [user(1, { ss12000Id: ext(1), isActive: false, deactivatedBySync: true })] }));
    expect(bySync.changes).toEqual([expect.objectContaining({ op: 'REACTIVATE', selected: true, autoApplicable: false })]);
    const byAdmin = diff(roster({ people: [p] }), slice({ users: [user(1, { ss12000Id: ext(1), isActive: false })] }));
    expect(byAdmin.changes).toEqual([expect.objectContaining({ op: 'CONFLICT', conflictCode: 'PERSON_DEACTIVATED_LOCALLY', selected: false })]);
  });

  it('produces no diff from a FULL fetch with no pupils while linked pupils exist (SS12000_SOURCE_EMPTY)', () => {
    const result = diff(roster({ people: [] }), slice({ users: [user(1, { ss12000Id: ext(1) })] }));
    expect(result).toMatchObject({ changes: [], sourceEmpty: 'PUPILS' });
    const staff = diff(roster({ people: [pupil(ext(5), 'A', 'B', 'a@skola.se')] }), slice({ users: [user(2, { role: 'TEACHER', ss12000Id: ext(2) })] }));
    expect(staff.sourceEmpty).toBe('STAFF');
  });

  it('holds a partial guardian end for the admin (RESPONSIBLE_ENDED_AT_SOURCE) and deactivates a guardian with no child left', () => {
    const people = [
      adult(ext(10), 'Kvar', 'G', 'kvar@hem.se', 'Privat'),
      pupil(ext(1), 'Barn', 'Ett', 'b1@skola.se', { responsibles: [{ personId: ext(10), securityMarking: null, relationType: 'Vårdnadshavare' }] }),
      pupil(ext(2), 'Barn', 'Två', 'b2@skola.se'),
    ];
    const local = slice({
      users: [
        user(1, { ss12000Id: ext(1), firstName: 'Barn', lastName: 'Ett', email: 'b1@skola.se' }),
        user(2, { ss12000Id: ext(2), firstName: 'Barn', lastName: 'Två', email: 'b2@skola.se' }),
        user(10, { ss12000Id: ext(10), role: 'GUARDIAN', firstName: 'Kvar', lastName: 'G', email: 'kvar@hem.se' }),
        user(11, { ss12000Id: ext(11), role: 'GUARDIAN', firstName: 'Borta', lastName: 'G', email: 'borta@hem.se' }),
      ],
      guardianLinks: [
        { guardianId: loc(10), studentId: loc(1), origin: 'SS12000' },
        { guardianId: loc(10), studentId: loc(2), origin: 'SS12000' },
        { guardianId: loc(11), studentId: loc(2), origin: 'MANUAL' },
      ],
    });
    const result = diff(roster({ people }), local);
    expect(only(result.changes, 'RESPONSIBLE', 'CONFLICT')).toEqual([
      expect.objectContaining({ conflictCode: 'RESPONSIBLE_ENDED_AT_SOURCE', localId: loc(2), after: expect.objectContaining({ guardianLocalId: loc(10) }) }),
    ]);
    expect(only(result.changes, 'PERSON', 'DEACTIVATE').map((c) => c.localId)).toEqual([loc(11)]);
  });
});

describe('computeDiff: groups and memberships', () => {
  it('CREATEs a Klass in the active year with the most common schoolYear of its members, lower on a tie', () => {
    const people = [
      pupil(ext(1), 'A', 'A', 'a@skola.se', { enrolments: [{ organisationId: ORG, schoolYear: 8, schoolType: 'GR', startDate: '2026-08-15', endDate: null, cancelled: false }] }),
      pupil(ext(2), 'B', 'B', 'b@skola.se'),
    ];
    const result = diff(roster({ people, groups: [group(ext(70), '7A', 'Klass', [ext(1), ext(2)])] }), slice());
    expect(only(result.changes, 'GROUP', 'CREATE')).toEqual([
      expect.objectContaining({ after: { name: '7A', kind: 'CLASS', academicYearId: YEAR, gradeLevel: 7 } }),
    ]);
    expect(only(result.changes, 'CLASS_MEMBERSHIP', 'MOVE').map((c) => [c.externalId, c.after?.['groupExternalId'], c.autoApplicable])).toEqual([
      [ext(1), ext(70), false],
      [ext(2), ext(70), false],
    ]);
  });

  it('LINKs a group by name only in the same year with the same kind, else GROUP_NAME_TAKEN', () => {
    const local = slice({ groups: [{ id: loc(70), name: '7A', kind: 'CLASS', academicYearId: YEAR, gradeLevel: 7, ss12000Id: null, updatedAt: new Date() }] });
    expect(only(diff(roster({ groups: [group(ext(70), '7A', 'Klass', [])] }), local).changes, 'GROUP')).toEqual([
      expect.objectContaining({ op: 'LINK', localId: loc(70) }),
    ]);
    expect(codes(diff(roster({ groups: [group(ext(70), '7A', 'Undervisning', [])] }), local).changes)).toEqual(['GROUP_NAME_TAKEN']);
  });

  it('writes nothing into a year that is not active, and flags a group spanning years', () => {
    const future = group(ext(70), '8A', 'Klass', [], { startDate: '2027-08-15', endDate: '2028-06-10' });
    expect(diff(roster({ groups: [future] }), slice()).changes).toEqual([]);
    const spanning = group(ext(71), '7B', 'Klass', [], { startDate: '2025-08-15', endDate: '2028-06-10' });
    expect(diff(roster({ groups: [spanning] }), slice()).changes.map((c) => [c.op, c.conflictCode])).toEqual([
      ['INFO', 'GROUP_SPANS_YEARS'],
      ['CREATE', null],
    ]);
    expect(codes(diff(roster({ groups: [group(ext(72), 'X', 'Klass', [], { startDate: '2030-01-01', endDate: null })] }), slice()).changes)).toEqual(['GROUP_OUTSIDE_YEARS']);
  });

  it('moves a linked pupil into a linked class automatically, keeps an admin\'s recent move, and conflicts on two classes', () => {
    const groups = [{ id: loc(70), name: '7A', kind: 'CLASS' as const, academicYearId: YEAR, gradeLevel: 7, ss12000Id: ext(70), updatedAt: new Date() },
      { id: loc(71), name: '7B', kind: 'CLASS' as const, academicYearId: YEAR, gradeLevel: 7, ss12000Id: ext(71), updatedAt: new Date() }];
    const p = pupil(ext(1), 'Förnamn', 'Efternamn', 'user1@skola.se');
    const moved = diff(roster({ people: [p], groups: [group(ext(70), '7A', 'Klass', [ext(1)])] }), slice({ groups, users: [user(1, { ss12000Id: ext(1), studentGroupId: loc(71) })] }));
    expect(moved.changes).toEqual([expect.objectContaining({ op: 'MOVE', localId: loc(1), autoApplicable: true, selected: true, after: expect.objectContaining({ groupLocalId: loc(70) }) })]);

    const edited = diff(
      roster({ people: [p], groups: [group(ext(70), '7A', 'Klass', [ext(1)])] }),
      slice({ groups, lastAppliedAt: new Date('2026-10-01T00:00:00Z'), users: [user(1, { ss12000Id: ext(1), studentGroupId: loc(71), updatedAt: new Date('2026-10-02T00:00:00Z') })] }),
    );
    expect(edited.changes).toEqual([expect.objectContaining({ op: 'MOVE', conflictCode: 'LOCAL_EDIT_SINCE_LAST_SYNC', selected: false, autoApplicable: false })]);

    const twice = diff(
      roster({ people: [p], groups: [group(ext(70), '7A', 'Klass', [ext(1)]), group(ext(71), '7B', 'Klass', [ext(1)])] }),
      slice({ groups, users: [user(1, { ss12000Id: ext(1), studentGroupId: loc(71) })] }),
    );
    expect(codes(twice.changes)).toEqual(['MEMBERSHIP_MULTIPLE_CLASSES']);
  });

  it('shows a pupil placed in next year\'s class as such and moves nobody, until that year is the active one', () => {
    const NEXT = '0a0a0a0a-0000-4000-8000-000000000002';
    const groups = [
      { id: loc(70), name: '7A', kind: 'CLASS' as const, academicYearId: YEAR, gradeLevel: 7, ss12000Id: ext(70), updatedAt: new Date() },
      { id: loc(90), name: '7A', kind: 'CLASS' as const, academicYearId: NEXT, gradeLevel: 7, ss12000Id: null, updatedAt: new Date() },
    ];
    const nextYear = { id: NEXT, startDate: '2027-08-16', endDate: '2028-06-09', isActive: false };
    const local = slice({ groups, users: [user(1, { ss12000Id: ext(1), studentGroupId: loc(90) })] });
    const register = roster({ people: [pupil(ext(1), 'Förnamn', 'Efternamn', 'user1@skola.se')], groups: [group(ext(70), '7A', 'Klass', [ext(1)])] });

    const before = diff(register, { ...local, years: [...local.years, nextYear] });
    expect(before.changes.filter((c) => c.entity === 'CLASS_MEMBERSHIP')).toEqual([
      expect.objectContaining({ op: 'INFO', conflictCode: 'MEMBERSHIP_PLACED_NEXT_YEAR', selected: false, autoApplicable: false }),
    ]);

    // The same pupil once the year they were placed in is the active one: the register's class is compared as usual.
    const activated = [...local.years.map((year) => ({ ...year, isActive: false })), { ...nextYear, isActive: true }];
    const after = diff(register, { ...local, years: activated });
    expect(after.changes.filter((c) => c.conflictCode === 'MEMBERSHIP_PLACED_NEXT_YEAR')).toEqual([]);
  });

  it('compares as usual a pupil left in an earlier year\'s class: only a later year is "placed next year"', () => {
    const LAST = '0a0a0a0a-0000-4000-8000-000000000003';
    const groups = [
      { id: loc(70), name: '7A', kind: 'CLASS' as const, academicYearId: YEAR, gradeLevel: 7, ss12000Id: ext(70), updatedAt: new Date() },
      { id: loc(91), name: '6A', kind: 'CLASS' as const, academicYearId: LAST, gradeLevel: 6, ss12000Id: null, updatedAt: new Date() },
    ];
    const local = slice({ groups, users: [user(1, { ss12000Id: ext(1), studentGroupId: loc(91) })] });
    const lastYear = { id: LAST, startDate: '2025-08-18', endDate: '2026-06-12', isActive: false };
    const result = diff(
      roster({ people: [pupil(ext(1), 'Förnamn', 'Efternamn', 'user1@skola.se')], groups: [group(ext(70), '7A', 'Klass', [ext(1)])] }),
      { ...local, years: [...local.years, lastYear] },
    );
    expect(result.changes.filter((c) => c.entity === 'CLASS_MEMBERSHIP')).toEqual([expect.objectContaining({ op: 'MOVE', autoApplicable: true })]);
  });

  it('preselects no deactivation from absence for next year\'s intake or their guardian, and every other one as before', () => {
    const NEXT = '0a0a0a0a-0000-4000-8000-000000000002';
    const groups = [{ id: loc(90), name: '7A', kind: 'CLASS' as const, academicYearId: NEXT, gradeLevel: 7, ss12000Id: null, updatedAt: new Date() }];
    const nextYear = { id: NEXT, startDate: '2027-08-16', endDate: '2028-06-09', isActive: false };
    // 1 starts next year and 2 is her guardian; 3 has no class and 4 is their guardian; 5 starts next year and is deleted at the source.
    const local = slice({
      groups,
      users: [
        user(1, { ss12000Id: ext(1), studentGroupId: loc(90) }),
        user(2, { ss12000Id: ext(2), role: 'GUARDIAN' }),
        user(3, { ss12000Id: ext(3) }),
        user(4, { ss12000Id: ext(4), role: 'GUARDIAN' }),
        user(5, { ss12000Id: ext(5), studentGroupId: loc(90) }),
      ],
      guardianLinks: [
        { guardianId: loc(2), studentId: loc(1), origin: 'SS12000' },
        { guardianId: loc(4), studentId: loc(3), origin: 'SS12000' },
      ],
    });
    const register = roster({ people: [pupil(ext(9), 'Kvar', 'Elev', 'kvar@skola.se')], duties: [duty(ext(59), ext(8))], deleted: { persons: [ext(5)], groups: [], duties: [] } });
    const held = (years: LocalSlice['years']) =>
      diff(register, { ...local, years })
        .changes.filter((c) => c.op === 'DEACTIVATE')
        .map((c) => [c.localId, c.after?.['reason'], c.conflictCode, c.selected, c.autoApplicable]);

    expect(held([...local.years, nextYear])).toEqual([
      [loc(1), 'ABSENT_FROM_SOURCE', 'ABSENT_BUT_PLACED_NEXT_YEAR', false, false],
      [loc(2), 'NO_ACTIVE_CHILD', 'ABSENT_BUT_PLACED_NEXT_YEAR', false, false],
      [loc(3), 'ABSENT_FROM_SOURCE', null, true, true],
      [loc(4), 'NO_ACTIVE_CHILD', null, true, true],
      [loc(5), 'DELETED_AT_SOURCE', null, true, true],
    ]);
    // Once the year they were placed in is the active one, the register of today is theirs too.
    const activated = [...local.years.map((year) => ({ ...year, isActive: false })), { ...nextYear, isActive: true }];
    expect(held(activated).map((row) => row[2])).toEqual([null, null, null, null, null]);
  });

  it('never writes a future year\'s class membership, and keeps a class when no active one is listed', () => {
    const p = pupil(ext(1), 'Förnamn', 'Efternamn', 'user1@skola.se');
    const future = group(ext(80), '8A', 'Klass', [ext(1)], { startDate: '2027-08-15', endDate: '2028-06-10' });
    future.memberships[0]!.startDate = '2026-10-01';
    const result = diff(roster({ people: [p], groups: [future] }), slice({ users: [user(1, { ss12000Id: ext(1), studentGroupId: loc(71) })] }));
    expect(result.changes.filter((c) => c.entity === 'CLASS_MEMBERSHIP')).toEqual([]);
  });

  it('ADDs teaching-group members, and holds one who left at the source for the admin (nothing is removed)', () => {
    const groups = [{ id: loc(90), name: 'Spanska 7', kind: 'TEACHING_GROUP' as const, academicYearId: YEAR, gradeLevel: null, ss12000Id: ext(90), updatedAt: new Date() }];
    const people = [pupil(ext(1), 'Förnamn', 'Efternamn', 'user1@skola.se'), pupil(ext(2), 'Förnamn', 'Efternamn', 'user2@skola.se')];
    const result = diff(
      roster({ people, groups: [group(ext(90), 'Spanska 7', 'Undervisning', [ext(1)])] }),
      slice({
        groups,
        users: [user(1, { ss12000Id: ext(1) }), user(2, { ss12000Id: ext(2) })],
        teachingMembers: [{ studentGroupId: loc(90), studentId: loc(2) }],
      }),
    );
    expect(only(result.changes, 'GROUP_MEMBERSHIP').map((c) => [c.op, c.localId, c.conflictCode, c.autoApplicable])).toEqual([
      ['ADD', loc(1), null, true],
      ['CONFLICT', loc(2), 'MEMBERSHIP_ENDED_AT_SOURCE', false],
    ]);
  });

  it('names a group deletedEntities lists GROUP_DELETED_AT_SOURCE and keeps the link', () => {
    const groups = [{ id: loc(70), name: '7A', kind: 'CLASS' as const, academicYearId: YEAR, gradeLevel: 7, ss12000Id: ext(70), updatedAt: new Date() }];
    const result = diff(roster({ mode: 'INCREMENTAL', deleted: { persons: [], groups: [ext(70)], duties: [] } }), slice({ groups }));
    expect(result.changes).toEqual([expect.objectContaining({ op: 'INFO', conflictCode: 'GROUP_DELETED_AT_SOURCE', localId: loc(70) })]);
  });
});

describe('computeDiff: guardians and duties', () => {
  it('ADDs a guardian link automatically only between two linked, unprotected people', () => {
    const people = [
      adult(ext(10), 'Förnamn', 'Efternamn', 'user10@skola.se', 'Privat'),
      pupil(ext(1), 'Förnamn', 'Efternamn', 'user1@skola.se', { responsibles: [{ personId: ext(10), securityMarking: null, relationType: 'God man' }] }),
    ];
    const linked = slice({ users: [user(1, { ss12000Id: ext(1) }), user(10, { ss12000Id: ext(10), role: 'GUARDIAN' })] });
    expect(diff(roster({ people }), linked).changes).toEqual([
      expect.objectContaining({ entity: 'RESPONSIBLE', op: 'ADD', autoApplicable: true, after: expect.objectContaining({ guardianLocalId: loc(10), relationType: 'God man' }) }),
    ]);
    const fresh = diff(roster({ people }), slice({ users: [user(1, { ss12000Id: ext(1) })] }));
    expect(only(fresh.changes, 'RESPONSIBLE')).toEqual([expect.objectContaining({ op: 'ADD', autoApplicable: false, after: expect.objectContaining({ guardianExternalId: ext(10), guardianLocalId: null }) })]);
  });

  it('calls a responsible the source names but nobody can provision RESPONSIBLE_NOT_PROVISIONED', () => {
    const people = [pupil(ext(1), 'Förnamn', 'Efternamn', 'user1@skola.se', { responsibles: [{ personId: ext(10), securityMarking: null, relationType: null }] })];
    expect(codes(diff(roster({ people }), slice({ users: [user(1, { ss12000Id: ext(1) })] })).changes)).toEqual(['RESPONSIBLE_NOT_PROVISIONED']);
  });

  it('links, updates and ends duty links for teachers, with no HR figure', () => {
    const people = [adult(ext(1), 'Förnamn', 'Efternamn', 'user1@skola.se', 'Skola personal')];
    const local = slice({
      users: [user(1, { role: 'TEACHER', ss12000Id: ext(1) })],
      dutyLinks: [
        { id: loc(500), userId: loc(1), academicYearId: YEAR, ss12000DutyId: ext(51), dutyRole: 'Lärare', startDate: '2026-08-01', endDate: null, ended: false },
        { id: loc(501), userId: loc(1), academicYearId: YEAR, ss12000DutyId: ext(52), dutyRole: 'Lärare', startDate: '2026-08-01', endDate: null, ended: false },
      ],
    });
    const result = diff(roster({ people, duties: [duty(ext(50), ext(1)), duty(ext(51), ext(1), 'Förstelärare')] }), local);
    const links = only(result.changes, 'DUTY_LINK');
    expect(links.map((c) => [c.op, c.externalId, c.autoApplicable])).toEqual([
      ['ADD', ext(50), true],
      ['UPDATE', ext(51), true],
      ['END', ext(52), true],
    ]);
    expect(JSON.stringify(links)).not.toMatch(/dutyPercent|hoursPerYear/);
  });

  it('takes a post a provider splits into a Duty per period as consecutive duty links, and the teacher stays as they are', () => {
    // A SchemaPro provider that shares employment splits a changing post: the
    // post's own Duty now ends before the leave, which is a Duty of its own,
    // and the figures after it are a third.
    const people = [adult(ext(1), 'Förnamn', 'Efternamn', 'user1@skola.se', 'Skola personal')];
    const local = slice({
      users: [user(1, { role: 'TEACHER', ss12000Id: ext(1) })],
      dutyLinks: [
        { id: loc(500), userId: loc(1), academicYearId: YEAR, ss12000DutyId: ext(50), dutyRole: 'Lärare', startDate: '2026-08-17', endDate: null, ended: false },
      ],
    });
    const split = [
      { ...duty(ext(50), ext(1), 'Lärare', { startDate: '2026-08-17', endDate: '2026-09-30' }), dutyPercent: 60 },
      { ...duty(ext(51), ext(1), 'Lärare', { startDate: '2026-10-01', endDate: '2026-10-31' }), dutyPercent: 40 },
      { ...duty(ext(52), ext(1), 'Lärare', { startDate: '2026-11-01', endDate: '2027-06-11' }), dutyPercent: 60 },
    ];
    const result = diff(roster({ people, duties: split }), local);
    expect(only(result.changes, 'DUTY_LINK').map((c) => [c.op, c.externalId])).toEqual([
      ['END', ext(50)],
      ['ADD', ext(51)],
      ['ADD', ext(52)],
    ]);
    // Always one Duty in force, so the teacher is neither demoted nor deactivated.
    expect(result.changes.filter((c) => c.entity !== 'DUTY_LINK')).toEqual([]);
    expect(JSON.stringify(result.changes)).not.toMatch(/dutyPercent/);
  });
});

describe('computeDiff: review findings (2026-10-11)', () => {
  it('names no local row on the dependants of a LINK the admin may deselect: name, class, group and guardian travel by source id', () => {
    // k3: P5's address is held by a different local pupil, G3's by an
    // unrelated local guardian, and the source's 7C name-matches a local 7C.
    const people = [
      adult(ext(30), 'Gull', 'Fem', 'g3@hem.se', 'Privat'),
      pupil(ext(5), 'Per', 'Fem', 'p5@skola.se', { responsibles: [{ personId: ext(30), securityMarking: null, relationType: 'Vårdnadshavare' }] }),
    ];
    const local = slice({
      users: [
        user(1, { email: 'p5@skola.se', firstName: 'Lisa', lastName: 'Annan' }),
        user(2, { email: 'g3@hem.se', role: 'GUARDIAN', firstName: 'Fel', lastName: 'Förälder' }),
      ],
      groups: [{ id: loc(70), name: '7C', kind: 'CLASS', academicYearId: YEAR, gradeLevel: 7, ss12000Id: null, updatedAt: new Date('2026-09-01T00:00:00Z') }],
    });
    const result = diff(roster({ people, groups: [group(ext(70), '7C', 'Klass', [ext(5)]), group(ext(71), 'MA7', 'Undervisning', [ext(5)])] }), local);
    // The LINKs themselves name the matched row: that is what the admin decides on.
    expect(only(result.changes, 'PERSON', 'LINK').map((c) => [c.externalId, c.localId])).toEqual([
      [ext(5), loc(1)],
      [ext(30), loc(2)],
    ]);
    expect(only(result.changes, 'GROUP', 'LINK').map((c) => c.localId)).toEqual([loc(70)]);
    // Nothing that depends on them does.
    const dependants = result.changes.filter((c) => !['LINK', 'RELINK'].includes(c.op));
    expect(dependants.length).toBeGreaterThanOrEqual(5);
    for (const change of dependants) {
      expect(change.localId).toBeNull();
      expect(change.after?.['groupLocalId'] ?? null).toBeNull();
      expect(change.after?.['guardianLocalId'] ?? null).toBeNull();
      expect(change.after?.['guardianName'] ?? null).toBeNull();
    }
    expect(only(result.changes, 'PERSON', 'UPDATE').map((c) => c.externalId).sort()).toEqual([ext(30), ext(5)].sort());
  });

  it('treats a refused person record as present: PERSON_RECORD_INVALID for the linked one, and absence-based deactivations wait for the admin', () => {
    // k12/k13: P3's record was refused by the parser (an empty givenName).
    const local = slice({
      users: [
        user(1, { ss12000Id: ext(1), firstName: 'Kvar', lastName: 'Elev', email: 'kvar@skola.se' }),
        user(3, { ss12000Id: ext(3) }),
        user(4, { ss12000Id: ext(4) }),
        user(10, { ss12000Id: ext(10), role: 'GUARDIAN' }),
      ],
    });
    const result = diff(
      roster({ people: [pupil(ext(1), 'Kvar', 'Elev', 'kvar@skola.se')], invalid: [{ entity: 'PERSON', externalId: ext(3) }] }),
      local,
    );
    expect(only(result.changes, 'PERSON', 'CONFLICT')).toEqual([
      expect.objectContaining({ conflictCode: 'PERSON_RECORD_INVALID', externalId: ext(3), localId: loc(3), selected: false, autoApplicable: false }),
    ]);
    const off = only(result.changes, 'PERSON', 'DEACTIVATE');
    expect(off.map((c) => [c.localId, c.after?.['reason'], c.conflictCode, c.selected, c.autoApplicable])).toEqual([
      [loc(4), 'ABSENT_FROM_SOURCE', 'ROSTER_HAS_INVALID_RECORDS', false, false],
      [loc(10), 'NO_ACTIVE_CHILD', 'ROSTER_HAS_INVALID_RECORDS', false, false],
    ]);
    // Evidence other than absence still counts in full.
    const gone = diff(
      roster({ people: [pupil(ext(1), 'Kvar', 'Elev', 'kvar@skola.se', { personStatus: 'Avliden' })], invalid: [{ entity: 'PERSON', externalId: ext(3) }] }),
      slice({ users: [user(1, { ss12000Id: ext(1) })] }),
    );
    expect(only(gone.changes, 'PERSON', 'DEACTIVATE')).toEqual([expect.objectContaining({ conflictCode: null, selected: true, autoApplicable: true })]);
  });

  it('calls a linked person\'s new address and a new person claiming it both PERSON_EMAIL_TAKEN, so the apply never hits the unique key', () => {
    // k14
    const people = [pupil(ext(1), 'Förnamn', 'Efternamn', 'shared@skola.se'), pupil(ext(7), 'Ny', 'Elev', 'shared@skola.se')];
    const result = diff(roster({ people }), slice({ users: [user(1, { ss12000Id: ext(1) })] }));
    expect(result.changes.map((c) => [c.externalId, c.op, c.conflictCode])).toEqual([
      [ext(1), 'CONFLICT', 'PERSON_EMAIL_TAKEN'],
      [ext(7), 'CONFLICT', 'PERSON_EMAIL_TAKEN'],
    ]);
  });

  it('names the holder of a duty that ends because it is absent at the source', () => {
    const local = slice({
      users: [user(1, { role: 'TEACHER', ss12000Id: ext(1) })],
      dutyLinks: [{ id: loc(500), userId: loc(1), academicYearId: YEAR, ss12000DutyId: ext(52), dutyRole: 'Förstelärare', startDate: '2026-08-01', endDate: null, ended: false }],
    });
    const result = diff(roster({ people: [adult(ext(1), 'Förnamn', 'Efternamn', 'user1@skola.se', 'Skola personal')], duties: [duty(ext(50), ext(1))] }), local);
    expect(only(result.changes, 'DUTY_LINK', 'END')).toEqual([
      expect.objectContaining({ localId: loc(500), after: expect.objectContaining({ userLocalId: loc(1), personExternalId: ext(1), reason: 'ABSENT_FROM_SOURCE' }) }),
    ]);
  });
});

describe('computeDiff: skolenheter', () => {
  const OTHER_UNIT = '20000000-0000-4000-8000-0000000000a2';
  const org = (patch: Record<string, unknown> = {}) => ({
    id: ORG, displayName: 'Ekskolan', organisationType: 'Skolenhet', schoolUnitCode: '12345678', schoolTypes: ['GR'], ...patch,
  });
  const at = (grade: number, organisationId = ORG) =>
    pupil(ext(100 + grade), `E${grade}`, 'Elev', `e${grade}@skola.se`, {
      enrolments: [{ organisationId, schoolYear: grade, schoolType: 'GR', startDate: '2026-08-15', endDate: null, cancelled: false }],
    });
  const units = (changes: ProposedChange[]) => only(changes, 'ORGANISATION');

  it('CREATEs a unit for a skolenhet nothing here is, with its code, skolformer and the årskurser its pupils are in', () => {
    const result = diff(roster({ organisations: [org({ schoolTypes: ['FKLASS', 'GR', 'FTH'] })], people: [at(0), at(4), at(6)] }), slice({ units: [] }));
    expect(units(result.changes)).toEqual([
      expect.objectContaining({
        op: 'CREATE', externalId: ORG, localId: null, selected: true, autoApplicable: false,
        after: { name: 'Ekskolan', code: '12345678', schoolTypes: ['FKLASS', 'FTH', 'GR'], gradeFrom: 0, gradeTo: 6 },
      }),
    ]);
  });

  it('LINKs the one unlinked unit with the code, or by name when the source gives none, and writes what the source owns', () => {
    const local = linkedUnit({ ss12000Id: null, name: 'Ekskolan F–9', schoolTypes: [], gradeFrom: 0, gradeTo: 9 });
    const byCode = units(diff(roster({ organisations: [org()], people: [at(7)] }), slice({ units: [local] })).changes);
    expect(byCode).toEqual([
      expect.objectContaining({ op: 'LINK', localId: UNIT, after: { ss12000Id: ORG }, autoApplicable: false }),
      // Written only if the LINK is: no local id, the source's id alone.
      expect.objectContaining({ op: 'UPDATE', localId: null, externalId: ORG, after: { name: 'Ekskolan' }, autoApplicable: false }),
      expect.objectContaining({ op: 'UPDATE', localId: null, externalId: ORG, after: { schoolTypes: ['GR'] }, autoApplicable: false }),
    ]);
    const byName = units(diff(roster({ organisations: [org({ schoolUnitCode: null, displayName: 'Ekskolan F–9' })] }), slice({ units: [{ ...local, code: null }] })).changes);
    expect(byName).toEqual([
      expect.objectContaining({ op: 'LINK', localId: UNIT, after: { ss12000Id: ORG } }),
      expect.objectContaining({ op: 'UPDATE', localId: null, after: { schoolTypes: ['GR'] } }),
    ]);
    // Another name and no code: a new unit, not a guess.
    expect(units(diff(roster({ organisations: [org({ schoolUnitCode: null })] }), slice({ units: [{ ...local, code: null }] })).changes).map((c) => c.op)).toEqual(['CREATE']);
  });

  it('UPDATEs what the source owns on a linked unit, one field a change, never automatically, and leaves out what the source does not give', () => {
    const result = diff(roster({ organisations: [org({ displayName: 'Eksskolan', schoolUnitCode: '87654321', schoolTypes: [] })] }), slice());
    expect(units(result.changes)).toEqual([
      expect.objectContaining({
        op: 'UPDATE', localId: UNIT, before: { unitName: 'Ekskolan', name: 'Ekskolan' }, after: { name: 'Eksskolan' },
        selected: true, autoApplicable: false,
      }),
      expect.objectContaining({
        op: 'UPDATE', localId: UNIT, before: { unitName: 'Ekskolan', code: '12345678' }, after: { code: '87654321' },
        selected: true, autoApplicable: false,
      }),
    ]);
  });

  it('gives a code the source lists twice to the first organisation only', () => {
    const result = diff(
      roster({ organisations: [org({ id: OTHER_ORG, displayName: 'Andra' }), org({ displayName: 'Första' })] }),
      slice({ units: [] }),
    );
    const creates = only(result.changes, 'ORGANISATION', 'CREATE').map((c) => [c.externalId, (c.after as { code: string | null }).code]);
    expect(creates).toEqual([
      [ORG, '12345678'],
      [OTHER_ORG, null],
    ]);
    expect(codes(units(result.changes))).toEqual(['SCHOOL_UNIT_CODE_TAKEN']);
  });

  it('never writes a code that is not eight digits, or one another unit holds', () => {
    const invalid = diff(roster({ organisations: [org({ schoolUnitCode: '1234-567' })] }), slice());
    expect(codes(units(invalid.changes))).toEqual(['SCHOOL_UNIT_CODE_INVALID']);
    const other = linkedUnit({ id: OTHER_UNIT, name: 'Annan', code: '87654321', ss12000Id: OTHER_ORG, gradeFrom: null, gradeTo: null });
    const taken = diff(roster({ organisations: [org({ schoolUnitCode: '8765 4321' })] }), slice({ units: [linkedUnit(), other] }));
    expect(units(taken.changes).map((c) => [c.op, c.conflictCode])).toEqual([
      ['CONFLICT', 'SCHOOL_UNIT_CODE_TAKEN'],
      ['INFO', 'SCHOOL_UNIT_NOT_CHOSEN'],
    ]);
  });

  it('widens a span to the årskurser enrolled, never narrows it, deselects it after a local edit, and refuses an overlap', () => {
    const narrow = linkedUnit({ gradeFrom: 7, gradeTo: 8 });
    const widened = units(diff(roster({ organisations: [org()], people: [at(7), at(9)] }), slice({ units: [narrow] })).changes);
    expect(widened).toEqual([
      expect.objectContaining({ op: 'UPDATE', before: { unitName: 'Ekskolan', gradeFrom: 7, gradeTo: 8 }, after: { gradeFrom: 7, gradeTo: 9 }, selected: true }),
    ]);
    expect(units(diff(roster({ organisations: [org()], people: [at(8)] }), slice({ units: [narrow] })).changes)).toEqual([]);
    const edited = units(diff(roster({ organisations: [org()], people: [at(9)] }), slice({ units: [narrow], lastAppliedAt: new Date('2026-08-01T00:00:00Z') })).changes);
    expect(edited).toEqual([expect.objectContaining({ conflictCode: 'LOCAL_EDIT_SINCE_LAST_SYNC', selected: false })]);
    const f6 = linkedUnit({ id: OTHER_UNIT, name: 'F–6', code: null, ss12000Id: null, gradeFrom: 0, gradeTo: 6 });
    const overlap = units(diff(roster({ organisations: [org()], people: [at(6), at(9)] }), slice({ units: [narrow, f6] })).changes);
    expect(overlap.map((c) => c.conflictCode)).toEqual(['SCHOOL_UNIT_SPAN_OVERLAP']);
    // A unit the admin wrote after the last apply keeps its span by default, also one this run links.
    const fresh = linkedUnit({ ss12000Id: null, gradeFrom: 7, gradeTo: 8, updatedAt: new Date('2026-10-01T00:00:00Z') });
    const linking = units(diff(roster({ organisations: [org()], people: [at(9)] }), slice({ units: [fresh], lastAppliedAt: new Date('2026-09-15T00:00:00Z') })).changes);
    expect(linking.find((c) => c.op === 'UPDATE' && c.after && 'gradeTo' in c.after)).toMatchObject({ conflictCode: 'LOCAL_EDIT_SINCE_LAST_SYNC', selected: false, localId: null });
    // An incremental run sees only the pupils that changed: no span from it.
    expect(units(diff(roster({ mode: 'INCREMENTAL', organisations: [org()], people: [at(9)] }), slice({ units: [narrow] })).changes)).toEqual([]);
  });

  it('notes an organisation of another type, a linked unit no longer chosen, and an S1 skolform SchemaPro does not hold', () => {
    const result = diff(roster({ organisations: [org({ organisationType: 'Skola' })] }), slice());
    expect(units(result.changes).map((c) => [c.op, c.conflictCode])).toEqual([['INFO', 'ORGANISATION_NOT_SKOLENHET']]);
    const gone = diff(roster({ organisations: [org({ id: OTHER_ORG, schoolUnitCode: '11111111' })] }), slice());
    expect(units(gone.changes).map((c) => [c.op, c.conflictCode, c.localId])).toEqual([
      ['CREATE', null, null],
      ['INFO', 'SCHOOL_UNIT_NOT_CHOSEN', UNIT],
    ]);
    const gy = diff(roster({ organisations: [org({ schoolTypes: ['GR', 'GY'] })] }), slice());
    expect(units(gy.changes)).toEqual([expect.objectContaining({ op: 'INFO', conflictCode: 'SCHOOL_UNIT_TYPES_UNSUPPORTED', after: { displayName: 'Ekskolan', schoolTypes: ['GY'] } })]);
  });

  it("calls a class whose årskurs puts it in another unit than the source's GROUP_UNIT_MISMATCH", () => {
    const f6 = linkedUnit({ id: OTHER_UNIT, name: 'Ekskolan F–6', code: '11111111', ss12000Id: OTHER_ORG, gradeFrom: 0, gradeTo: 6 });
    const u79 = linkedUnit({ name: 'Ekskolan 7–9', gradeFrom: 7, gradeTo: 9 });
    const klass = (grade: number) => ({ id: loc(900 + grade), name: `${grade}A`, kind: 'CLASS' as const, academicYearId: YEAR, gradeLevel: grade, ss12000Id: ext(900 + grade), updatedAt: new Date('2026-09-01T00:00:00Z') });
    const result = diff(
      roster({
        organisations: [org({ displayName: 'Ekskolan 7–9' }), org({ id: OTHER_ORG, displayName: 'Ekskolan F–6', schoolUnitCode: '11111111' })],
        groups: [group(ext(906), '6A', 'Klass', [], { organisationId: ORG }), group(ext(907), '7A', 'Klass', [])],
      }),
      slice({ units: [f6, u79], groups: [klass(6), klass(7)] }),
    );
    const mismatch = only(result.changes, 'GROUP', 'CONFLICT').filter((c) => c.conflictCode === 'GROUP_UNIT_MISMATCH');
    expect(mismatch).toEqual([
      expect.objectContaining({ externalId: ext(906), localId: loc(906), after: { name: '6A', gradeLevel: 6, sourceUnit: 'Ekskolan 7–9', localUnit: 'Ekskolan F–6' } }),
    ]);

    // F–6 linked by its code in this very run: 6A at that skolenhet is where it belongs.
    const linking = diff(
      roster({
        organisations: [org({ displayName: 'Ekskolan 7–9' }), org({ id: OTHER_ORG, displayName: 'Ekskolan F–6', schoolUnitCode: '11111111' })],
        groups: [group(ext(906), '6A', 'Klass', [], { organisationId: OTHER_ORG }), group(ext(907), '7A', 'Klass', [])],
      }),
      slice({ units: [{ ...f6, ss12000Id: null }, u79], groups: [klass(6), klass(7)] }),
    );
    expect(only(linking.changes, 'ORGANISATION', 'LINK').map((c) => c.localId)).toEqual([OTHER_UNIT]);
    expect(linking.changes.filter((c) => c.conflictCode === 'GROUP_UNIT_MISMATCH')).toEqual([]);
  });

  // SFS 2025:729: from HT 2028 the register numbers its årskurser one higher
  // than the nioåriga a unit's span is stated in. The span is read through
  // the läsår containing today; a class is placed by the active läsår's
  // numbering, as övergångsbestämmelse 5 reads the span (unitSpanIn).
  const HT2028 = 'a0000000-0000-4000-8000-000000000003';
  const years2028 = (numbering: 'TIOARIG' | 'NIOARIG' | null, active: string = HT2028): LocalSlice['years'] => [
    { id: NEXT_YEAR, startDate: '2027-08-01', endDate: '2028-07-31', isActive: active === NEXT_YEAR },
    { id: HT2028, startDate: '2028-08-01', endDate: '2029-07-31', isActive: active === HT2028, ...(numbering ? { gradeNumbering: numbering } : {}) },
  ];
  const autumn2028 = (r: FetchedRoster, l: LocalSlice) => computeDiff({ roster: r, local: l, today: '2028-10-10', organisationIds: [ORG] });

  it("reads a tioårig register's 8–10 as the unit's 7–9, never a widening to 10, and its 7 as the nioåriga 6", () => {
    const u79 = linkedUnit({ gradeFrom: 7, gradeTo: 9 });
    const register = roster({ organisations: [org()], people: [at(8), at(10)] });
    expect(units(autumn2028(register, slice({ units: [u79], years: years2028('TIOARIG') })).changes)).toEqual([]);
    // The same register in a nioårig läsår: 10 is specialskolans tionde, beyond 7–9.
    expect(units(autumn2028(register, slice({ units: [u79], years: years2028(null) })).changes)).toEqual([
      expect.objectContaining({ op: 'UPDATE', before: { unitName: 'Ekskolan', gradeFrom: 7, gradeTo: 9 }, after: { gradeFrom: 7, gradeTo: 10 } }),
    ]);
    // A tioårig 7 is the åldersband of the nioåriga 6: the unit widens down, as its span is stated.
    const younger = roster({ organisations: [org()], people: [at(7), at(10)] });
    expect(units(autumn2028(younger, slice({ units: [u79], years: years2028('TIOARIG') })).changes)).toEqual([
      expect.objectContaining({ op: 'UPDATE', before: { unitName: 'Ekskolan', gradeFrom: 7, gradeTo: 9 }, after: { gradeFrom: 6, gradeTo: 9 } }),
    ]);
  });

  it("reads a tioårig register's new åk 1 as a 1–6 unit's 1, never a widening to förskoleklass, also beside an F unit", () => {
    // Övergångsbestämmelse 5: an approval from åk 1 covers the new åk 1, and
    // one for förskoleklass alone covers nothing (unitGradeOf, unitSpanIn).
    const u16 = linkedUnit({ gradeFrom: 1, gradeTo: 6 });
    const register = roster({ organisations: [org()], people: [at(1), at(7)] });
    expect(units(autumn2028(register, slice({ units: [u16], years: years2028('TIOARIG') })).changes)).toEqual([]);
    // The school's own förskoleklass unit, no source's: what overlaps() measures a span against.
    const fOnly = linkedUnit({ id: OTHER_UNIT, name: 'Ekskolan F', code: '11111111', ss12000Id: null, gradeFrom: 0, gradeTo: 0 });
    expect(units(autumn2028(register, slice({ units: [fOnly, u16], years: years2028('TIOARIG') })).changes)).toEqual([]);
    // Not yet a unit: created at 1–6, beside the F unit it does not overlap.
    expect(units(autumn2028(register, slice({ units: [fOnly], years: years2028('TIOARIG') })).changes)).toEqual([
      expect.objectContaining({ op: 'CREATE', after: expect.objectContaining({ gradeFrom: 1, gradeTo: 6 }) }),
    ]);
  });

  it('CREATEs a unit for a tioårig register with its pupils\' årskurser in the nioåriga numbering', () => {
    const result = autumn2028(roster({ organisations: [org()], people: [at(2), at(5), at(7)] }), slice({ units: [], years: years2028('TIOARIG') }));
    expect(units(result.changes)).toEqual([
      expect.objectContaining({ op: 'CREATE', after: { name: 'Ekskolan', code: '12345678', schoolTypes: ['GR'], gradeFrom: 1, gradeTo: 6 } }),
    ]);
  });

  it('reads the register through the läsår containing today, also while last year is still the active one', () => {
    const u79 = linkedUnit({ gradeFrom: 7, gradeTo: 9 });
    const register = roster({ organisations: [org()], people: [at(8), at(10)] });
    expect(units(autumn2028(register, slice({ units: [u79], years: years2028('TIOARIG', NEXT_YEAR) })).changes)).toEqual([]);
  });

  it('places a class of a tioårig läsår by its årskurs as övergångsbestämmelse 5 reads the span, and names the årskurs as the läsår does', () => {
    const f6 = linkedUnit({ id: OTHER_UNIT, name: 'Ekskolan F–6', code: '11111111', ss12000Id: OTHER_ORG, gradeFrom: 0, gradeTo: 6 });
    const u79 = linkedUnit({ name: 'Ekskolan 7–9', gradeFrom: 7, gradeTo: 9 });
    const klass = (grade: number) => ({
      id: loc(900 + grade), name: `${grade}A`, kind: 'CLASS' as const, academicYearId: HT2028, gradeLevel: grade, ss12000Id: ext(900 + grade),
      updatedAt: new Date('2028-09-01T00:00:00Z'),
    });
    const term = { startDate: '2028-08-15', endDate: '2029-06-10' };
    const register = roster({
      organisations: [org({ displayName: 'Ekskolan 7–9' }), org({ id: OTHER_ORG, displayName: 'Ekskolan F–6', schoolUnitCode: '11111111' })],
      // Both at 7–9: the tioåriga 7A is the nioåriga 6:orna, F–6's (1–7); 8A is 7–9's (8–10).
      groups: [group(ext(907), '7A', 'Klass', [], term), group(ext(908), '8A', 'Klass', [], term)],
    });
    const mismatch = (numbering: 'TIOARIG' | null) =>
      autumn2028(register, slice({ units: [f6, u79], groups: [klass(7), klass(8)], years: years2028(numbering) })).changes.filter(
        (c) => c.conflictCode === 'GROUP_UNIT_MISMATCH',
      );
    expect(mismatch('TIOARIG')).toEqual([
      expect.objectContaining({ externalId: ext(907), localId: loc(907), after: { name: '7A', gradeLevel: 7, sourceUnit: 'Ekskolan 7–9', localUnit: 'Ekskolan F–6' } }),
    ]);
    expect(mismatch(null)).toEqual([]);

    // A Klass of the register's 8:or and a 10:a is the tioårig läsår's 8, lower on a tie, not the nioåriga 7.
    const created = autumn2028(
      roster({ people: [at(8), at(10)], groups: [group(ext(70), '8B', 'Klass', [ext(108), ext(110)], term)] }),
      slice({ years: years2028('TIOARIG') }),
    );
    expect(only(created.changes, 'GROUP', 'CREATE')).toEqual([
      expect.objectContaining({ after: { name: '8B', kind: 'CLASS', academicYearId: HT2028, gradeLevel: 8 } }),
    ]);
  });

  it('a nioårig läsår, stated or left out, proposes exactly what it did before', () => {
    const stated = slice().years.map((year) => ({ ...year, gradeNumbering: 'NIOARIG' as const }));
    const narrow = linkedUnit({ gradeFrom: 7, gradeTo: 8 });
    const widening = roster({ organisations: [org()], people: [at(7), at(9)] });
    expect(diff(widening, slice({ units: [narrow], years: stated })).changes).toEqual(diff(widening, slice({ units: [narrow] })).changes);
    const f6 = linkedUnit({ id: OTHER_UNIT, name: 'Ekskolan F–6', code: '11111111', ss12000Id: OTHER_ORG, gradeFrom: 0, gradeTo: 6 });
    const u79 = linkedUnit({ name: 'Ekskolan 7–9', gradeFrom: 7, gradeTo: 9 });
    const klass = (grade: number) => ({ id: loc(900 + grade), name: `${grade}A`, kind: 'CLASS' as const, academicYearId: YEAR, gradeLevel: grade, ss12000Id: ext(900 + grade), updatedAt: new Date('2026-09-01T00:00:00Z') });
    const placing = roster({
      organisations: [org({ displayName: 'Ekskolan 7–9' }), org({ id: OTHER_ORG, displayName: 'Ekskolan F–6', schoolUnitCode: '11111111' })],
      groups: [group(ext(906), '6A', 'Klass', []), group(ext(907), '7A', 'Klass', [])],
    });
    const local = { units: [f6, u79], groups: [klass(6), klass(7)] };
    const before = diff(placing, slice(local)).changes;
    expect(codes(before)).toEqual(['GROUP_UNIT_MISMATCH']);
    expect(diff(placing, slice({ ...local, years: stated })).changes).toEqual(before);
  });

  it("places the active nioårig läsår's classes in its own numbering, while the register is read through the tioårig läsår containing today", () => {
    const f6 = linkedUnit({ id: OTHER_UNIT, name: 'Ekskolan F–6', code: '11111111', ss12000Id: OTHER_ORG, gradeFrom: 0, gradeTo: 6 });
    const u79 = linkedUnit({ name: 'Ekskolan 7–9', gradeFrom: 7, gradeTo: 9 });
    const klass = (grade: number) => ({
      id: loc(900 + grade), name: `${grade}A`, kind: 'CLASS' as const, academicYearId: NEXT_YEAR, gradeLevel: grade, ss12000Id: ext(900 + grade),
      updatedAt: new Date('2028-06-01T00:00:00Z'),
    });
    const lastTerm = { startDate: '2027-08-15', endDate: '2028-06-10' };
    const result = autumn2028(
      roster({
        organisations: [org({ displayName: 'Ekskolan 7–9' }), org({ id: OTHER_ORG, displayName: 'Ekskolan F–6', schoolUnitCode: '11111111' })],
        // Today's tioåriga 8:or and 10:or, and last year's nioåriga 6A and 7A, both at 7–9.
        people: [at(8), at(10)],
        groups: [group(ext(906), '6A', 'Klass', [], lastTerm), group(ext(907), '7A', 'Klass', [], lastTerm)],
      }),
      slice({ units: [f6, u79], groups: [klass(6), klass(7)], years: years2028('TIOARIG', NEXT_YEAR) }),
    );
    // The register is tioårig: 7–9 holds its 8–10.
    expect(units(result.changes)).toEqual([]);
    // Last year's 7A is the nioåriga 7, 7–9's as the source has it, not the tioåriga 7 F–6 would hold; its 6A is F–6's.
    expect(result.changes.filter((c) => c.conflictCode === 'GROUP_UNIT_MISMATCH')).toEqual([
      expect.objectContaining({ externalId: ext(906), localId: loc(906), after: { name: '6A', gradeLevel: 6, sourceUnit: 'Ekskolan 7–9', localUnit: 'Ekskolan F–6' } }),
    ]);
  });

  it('reads the register in the nioårig läsår containing today, though the tioårig läsår after it is already the active one', () => {
    const u79 = linkedUnit({ gradeFrom: 7, gradeTo: 9 });
    const register = roster({ organisations: [org()], people: [at(8), at(10)] });
    const july = computeDiff({ roster: register, local: slice({ units: [u79], years: years2028('TIOARIG') }), today: '2028-07-15', organisationIds: [ORG] });
    // In 2027/28 the register's 10 is specialskolans tionde: beyond 7–9.
    expect(units(july.changes)).toEqual([
      expect.objectContaining({ op: 'UPDATE', before: { unitName: 'Ekskolan', gradeFrom: 7, gradeTo: 9 }, after: { gradeFrom: 7, gradeTo: 10 } }),
    ]);
  });

  it("places a tioårig 1A in the 1–6 unit beside an F unit, as övergångsbestämmelse 5 reads an approval from åk 1, and a 7A there too", () => {
    const f = linkedUnit({ id: OTHER_UNIT, name: 'Ekskolan F', code: '11111111', ss12000Id: OTHER_ORG, gradeFrom: 0, gradeTo: 0 });
    const u16 = linkedUnit({ name: 'Ekskolan 1–6', gradeFrom: 1, gradeTo: 6 });
    const klass = (grade: number) => ({
      id: loc(900 + grade), name: `${grade}A`, kind: 'CLASS' as const, academicYearId: HT2028, gradeLevel: grade, ss12000Id: ext(900 + grade),
      updatedAt: new Date('2028-09-01T00:00:00Z'),
    });
    const term = { startDate: '2028-08-15', endDate: '2029-06-10' };
    const register = roster({
      organisations: [org({ displayName: 'Ekskolan 1–6' }), org({ id: OTHER_ORG, displayName: 'Ekskolan F', schoolUnitCode: '11111111' })],
      groups: [group(ext(901), '1A', 'Klass', [], term), group(ext(907), '7A', 'Klass', [], term)],
    });
    const mismatch = (numbering: 'TIOARIG' | null) =>
      autumn2028(register, slice({ units: [f, u16], groups: [klass(1), klass(7)], years: years2028(numbering) })).changes.filter(
        (c) => c.conflictCode === 'GROUP_UNIT_MISMATCH',
      );
    // The F unit holds nothing in a tioårig läsår: the new åk 1 is not the nioåriga förskoleklass.
    expect(mismatch('TIOARIG')).toEqual([]);
    // Nioårig, 7A is in no span: the first unit's, F, in the nioårig order.
    expect(mismatch(null)).toEqual([
      expect.objectContaining({ externalId: ext(907), localId: loc(907), after: { name: '7A', gradeLevel: 7, sourceUnit: 'Ekskolan 1–6', localUnit: 'Ekskolan F' } }),
    ]);
  });
});

describe('brakeTripped', () => {
  it('trips above max(floor, percent of the linked active people)', () => {
    const five = Array.from({ length: 5 }, () => ({ op: 'DEACTIVATE' as const }));
    expect(brakeTripped(five, 100, 5, 2)).toBe(false);
    expect(brakeTripped([...five, { op: 'DEACTIVATE' }], 100, 5, 2)).toBe(true);
    expect(brakeTripped(Array.from({ length: 30 }, () => ({ op: 'DEACTIVATE' as const })), 1000, 5, 2)).toBe(true);
    expect(brakeTripped(Array.from({ length: 20 }, () => ({ op: 'DEACTIVATE' as const })), 1000, 5, 2)).toBe(false);
  });
});

describe('determinism', () => {
  it('gives the same changes in the same order for the same input', () => {
    const people = [pupil(ext(2), 'B', 'B', 'b@skola.se'), pupil(ext(1), 'A', 'A', 'a@skola.se')];
    const a = diff(roster({ people, groups: [group(ext(70), '7A', 'Klass', [ext(1), ext(2)])] }), slice());
    const b = diff(roster({ people: [...people].reverse(), groups: [group(ext(70), '7A', 'Klass', [ext(2), ext(1)])] }), slice());
    expect(a.changes).toEqual(b.changes);
  });
});
