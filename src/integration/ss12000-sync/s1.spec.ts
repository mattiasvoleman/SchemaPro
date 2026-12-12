import { s1Duty, s1Group, s1Pupil } from '../../../test/utils/ss12000-mock-provider';
import {
  DUTY_ROLES,
  S1_SOURCE,
  activeOn,
  dateOf,
  isProtected,
  parseDeletedEntities,
  parseDuty,
  parseGroup,
  parseOrganisation,
  parsePerson,
  uuidOf,
  adultFromOf,
} from './s1';

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';

describe('S1 transcription (SS12000 2.1.0)', () => {
  it('names its source: SIS TK450, version 2.1.0, with the sha256 of the YAML read', () => {
    expect(S1_SOURCE.version).toBe('2.1.0');
    expect(S1_SOURCE.url).toBe('https://www.sis.se/globalassets/standardutveckling/tksidor/tk-450/openapi_ss12000_version2_1_0.yaml');
    expect(S1_SOURCE.sha256).toBe('aee9a95a4c5bd25cebaf357d266592f94e9388ae785ee9ac3b58e1992acccd28');
  });

  it('keeps every DutyRole S1 lists, spelled as S1 spells it', () => {
    expect(DUTY_ROLES).toHaveLength(19);
    expect(DUTY_ROLES).toEqual(expect.arrayContaining(['Lärare', 'Speciallärare/specialpedagog', 'Studie- och yrkesvägledare', 'Förskolechef']));
  });

  describe('uuidOf', () => {
    it('lowercases and accepts any RFC 4122 version, not only v4', () => {
      expect(uuidOf('AAAAAAAA-0000-1000-8000-000000000001')).toBe('aaaaaaaa-0000-1000-8000-000000000001');
      expect(uuidOf(' aaaaaaaa-0000-7000-8000-000000000001 ')).toBe('aaaaaaaa-0000-7000-8000-000000000001');
    });
    it('refuses anything that is not a uuid', () => {
      for (const value of ['', 'abc', 42, null, 'aaaaaaaa-0000-4000-8000-00000000000g', '{aaaaaaaa-0000-4000-8000-000000000001}']) {
        expect(uuidOf(value)).toBeNull();
      }
    });
  });

  it('reads a full-date, cuts a date-time to its day, and refuses a day that does not exist', () => {
    expect(dateOf('2026-10-10')).toBe('2026-10-10');
    expect(dateOf('2026-10-10T08:00:00+02:00')).toBe('2026-10-10');
    expect(dateOf('2026-02-30')).toBeNull();
    expect(dateOf('10/10/2026')).toBeNull();
  });

  it('treats an end date as inclusive and an absent one as open (S1: "Inkluderande")', () => {
    expect(activeOn('2026-10-10', '2026-08-15', '2026-10-10')).toBe(true);
    expect(activeOn('2026-10-11', '2026-08-15', '2026-10-10')).toBe(false);
    expect(activeOn('2026-10-10', '2026-10-10', null)).toBe(true);
    expect(activeOn('2026-10-09', '2026-10-10', null)).toBe(false);
  });

  it('calls a person protected for Sekretessmarkering and Skyddad folkbokföring only', () => {
    expect(isProtected('Ingen')).toBe(false);
    expect(isProtected(null)).toBe(false);
    expect(isProtected('Sekretessmarkering')).toBe(true);
    expect(isProtected('Skyddad folkbokföring')).toBe(true);
  });

  it('fails CLOSED on a marking that is not byte-identical to S1: NFD, case, whitespace or an unknown value is protected', () => {
    const nfd = 'Skyddad folkbokföring'.normalize('NFD');
    expect(nfd).not.toBe('Skyddad folkbokföring');
    const marked = (value: unknown, on: 'person' | 'responsible' | 'member') => {
      const id = 'bbbbbbbb-0000-4000-8000-000000000001';
      const ref = { id: 'cccccccc-0000-4000-8000-000000000001', securityMarking: value };
      if (on === 'member') {
        const group = s1Group('eeeeeeee-0000-4000-8000-000000000001', '7A', 'Klass', ORG, []);
        group['groupMemberships'] = [{ person: value === undefined ? { id: ref.id } : ref, startDate: '2026-08-15' }];
        const parsed = parseGroup(group);
        return parsed.ok ? parsed.value.memberships[0]!.personSecurityMarking : 'NOT PARSED';
      }
      const raw = s1Pupil(id, 'A', 'B', 'a@skola.se', ORG);
      if (on === 'person') {
        if (value === undefined) delete raw['securityMarking'];
        else raw['securityMarking'] = value;
      } else raw['responsibles'] = [{ person: value === undefined ? { id: ref.id } : ref, relationType: 'Vårdnadshavare' }];
      const parsed = parsePerson(raw);
      if (!parsed.ok) return 'NOT PARSED';
      return on === 'person' ? parsed.value.securityMarking : parsed.value.responsibles[0]!.securityMarking;
    };
    for (const on of ['person', 'responsible', 'member'] as const) {
      expect(marked(nfd, on)).toBe('Skyddad folkbokföring');
      expect(marked('Skyddad Folkbokföring', on)).toBe('Skyddad folkbokföring');
      expect(marked('Sekretessmarkering ', on)).toBe('Sekretessmarkering');
      expect(marked(' ingen', on)).toBe('Ingen');
      for (const odd of ['Okänd', '', 42]) expect(isProtected(marked(odd, on) as never)).toBe(true);
      expect(isProtected(marked(undefined, on) as never)).toBe(false);
    }
  });

  // The day a pupil is of age (K6b): the 18th birthday; born 29 February, 1 March.
  it.each([
    ['2010-01-01', '2028-01-01'],
    ['2008-02-29', '2026-03-01'],
    ['2012-02-29', '2030-03-01'],
    ['2009-12-31', '2027-12-31'],
    ['2010-05-17T00:00:00Z', '2028-05-17'],
    ['2010-02-30', null],
    ['1899-12-31', null],
    ['2027-01-01', null],
    // Older than 25 on the day of the sync: the registers' placeholders and mistakes. Twenty-five is still a pupil.
    ['1900-01-01', null],
    ['1970-01-01', null],
    ['2000-12-11', null],
    ['2000-12-12', '2018-12-12'],
    ['17 maj 2010', null],
    [undefined, null],
    [20100517, null],
  ])('is of age on the 18th birthday: born %s, from %s', (born, from) => {
    expect(adultFromOf(born, '2026-12-11')).toBe(from);
  });

  describe('parsePerson', () => {
    const raw = s1Pupil('BBBBBBBB-0000-4000-8000-000000000001', ' Ella ', 'Ek', 'ella@skola.se', ORG, {
      schoolYear: 7,
      responsibles: [{ id: 'cccccccc-0000-4000-8000-000000000001', securityMarking: 'Sekretessmarkering' }],
    });

    it('keeps what the diff needs, lowercasing ids and trimming names', () => {
      const parsed = parsePerson(raw);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.value).toMatchObject({
        id: 'bbbbbbbb-0000-4000-8000-000000000001',
        givenName: 'Ella',
        familyName: 'Ek',
        securityMarking: 'Ingen',
        emails: [{ value: 'ella@skola.se', type: 'Skola elev' }],
        enrolments: [{ organisationId: ORG, schoolYear: 7, schoolType: 'GR', endDate: null, cancelled: false }],
        responsibles: [{ personId: 'cccccccc-0000-4000-8000-000000000001', securityMarking: 'Sekretessmarkering', relationType: 'Vårdnadshavare' }],
      });
    });

    it('drops civicNo, birthDate, sex, addresses, phone numbers and photo at parse', () => {
      const parsed = parsePerson({ ...raw, photo: 'https://example.invalid/p.jpg' });
      const text = JSON.stringify(parsed);
      for (const leaked of ['201001012384', '2010-01-01', 'Kvinna', 'Hemliga vägen', '070-0000000', 'p.jpg', 'civicNo', 'addresses', 'phoneNumbers']) {
        expect(text).not.toContain(leaked);
      }
    });

    it('keeps a pupil’s day of age and never the birth date, and reads no birth date of anybody without an enrolment', () => {
      const pupil = parsePerson({ ...raw, birthDate: '2010-05-17' });
      expect(pupil.ok && pupil.value.adultFrom).toBe('2028-05-17');
      expect(JSON.stringify(pupil)).not.toContain('2010-05-17');
      const staff = parsePerson({ ...raw, birthDate: '1980-05-17', enrolments: [] });
      expect(staff.ok && staff.value.adultFrom).toBeNull();
      const unknown = parsePerson({ ...raw, birthDate: undefined });
      expect(unknown.ok && unknown.value.adultFrom).toBeNull();
    });

    it('says that a pupil’s birth date could not be used, never which, and nothing about a missing one or anybody else', () => {
      const placeholder = parsePerson({ ...raw, birthDate: '1900-01-01' });
      expect(placeholder.ok && [placeholder.value.adultFrom, placeholder.value.birthDateUnusable]).toEqual([null, true]);
      expect(JSON.stringify(placeholder)).not.toContain('1900-01-01');
      for (const over of [{ birthDate: '2010-05-17' }, { birthDate: undefined }, { birthDate: null }, { birthDate: '1970-01-01', enrolments: [] }]) {
        const parsed = parsePerson({ ...raw, ...over });
        expect(parsed.ok && parsed.value.birthDateUnusable).toBe(false);
      }
    });

    it('refuses a record missing a required field, naming its id when one could be read', () => {
      expect(parsePerson({ ...raw, familyName: '' })).toEqual({ ok: false, externalId: 'bbbbbbbb-0000-4000-8000-000000000001' });
      expect(parsePerson({ ...raw, id: 'not-a-uuid' })).toEqual({ ok: false, externalId: null });
      expect(parsePerson('nope')).toEqual({ ok: false, externalId: null });
    });

    it('ignores an email of a type S1 does not define, and an enrolment without its required fields', () => {
      const parsed = parsePerson({
        ...raw,
        emails: [{ value: 'x@y.se', type: 'Jobb' }, { value: 'ok@y.se', type: 'Privat' }],
        enrolments: [{ enroledAt: { id: ORG }, schoolType: 'GR' }],
      });
      expect(parsed.ok && parsed.value.emails).toEqual([{ value: 'ok@y.se', type: 'Privat' }]);
      expect(parsed.ok && parsed.value.enrolments).toEqual([]);
    });
  });

  it('parses a Group with its memberships (a direct property, Group_allOf)', () => {
    const parsed = parseGroup(s1Group('dddddddd-0000-4000-8000-000000000001', '7A', 'Klass', ORG, ['BBBBBBBB-0000-4000-8000-000000000001']));
    expect(parsed.ok && parsed.value).toMatchObject({
      id: 'dddddddd-0000-4000-8000-000000000001',
      displayName: '7A',
      groupType: 'Klass',
      organisationId: ORG,
      memberships: [{ personId: 'bbbbbbbb-0000-4000-8000-000000000001' }],
    });
    expect(parseGroup({ id: 'dddddddd-0000-4000-8000-000000000001', displayName: '7A', groupType: 'Klass' })).toEqual({
      ok: false,
      externalId: 'dddddddd-0000-4000-8000-000000000001',
    });
    expect(parseGroup({ ...s1Group('dddddddd-0000-4000-8000-000000000001', '7A', 'Klass', ORG, []), groupType: 'Klassen' }).ok).toBe(false);
  });

  it('parses a Duty and never keeps dutyPercent, hoursPerYear or the signature', () => {
    const parsed = parseDuty(s1Duty('eeeeeeee-0000-4000-8000-000000000001', 'ffffffff-0000-4000-8000-000000000001', ORG));
    expect(parsed.ok).toBe(true);
    const text = JSON.stringify(parsed);
    expect(text).not.toMatch(/dutyPercent|hoursPerYear|ABCD|1440/);
    expect(parseDuty({ ...s1Duty('eeeeeeee-0000-4000-8000-000000000001', 'ffffffff-0000-4000-8000-000000000001', ORG), dutyRole: 'Lärarinna' }).ok).toBe(false);
  });

  it('parses an Organisation and refuses one without an organisationType from the enum', () => {
    expect(parseOrganisation({ id: ORG, displayName: 'Skolan', organisationType: 'Skolenhet', schoolUnitCode: '123' })).toEqual({
      ok: true,
      value: { id: ORG, displayName: 'Skolan', organisationType: 'Skolenhet', schoolUnitCode: '123', schoolTypes: [] },
    });
    // schoolTypes: S1's enum values once each; anything else is not a skolform.
    expect(
      parseOrganisation({ id: ORG, displayName: 'Skolan', organisationType: 'Skolenhet', schoolTypes: ['GR', 'FKLASS', 'GR', 'Grundskola', 7, 'GY'] }),
    ).toMatchObject({ ok: true, value: { schoolTypes: ['GR', 'FKLASS', 'GY'] } });
    expect(parseOrganisation({ id: ORG, displayName: 'Skolan', organisationType: 'Gymnasium' }).ok).toBe(false);
  });

  it('reads deletedEntities.persons, groups and duties, ignoring the other categories and non-uuids', () => {
    expect(
      parseDeletedEntities({ persons: ['BBBBBBBB-0000-4000-8000-000000000001', 'x'], groups: [], activitites: ['dddddddd-0000-4000-8000-000000000001'] }),
    ).toEqual({ persons: ['bbbbbbbb-0000-4000-8000-000000000001'], groups: [], duties: [] });
    expect(parseDeletedEntities([])).toBeNull();
  });
});
