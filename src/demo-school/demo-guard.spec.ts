import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEMO, isDemoAddress, isRealContact, isReservedAddress, isReservedDomain, judgeDatabase, judgeDemoSchool, refusalText, type SchoolFacts } from './demo-guard';

/** The demo school as the seed makes it, as far as the guard looks: its name, its people at the demo's domain, and nothing tied to it. */
const demo = (overrides: Partial<SchoolFacts> = {}): SchoolFacts => ({
  slug: DEMO.slug,
  name: DEMO.name,
  emails: ['admin@demo-skola.example.com', 'anna.lindqvist@demo-skola.example.com', 'elsa.berg.7a@demo-skola.example.com'],
  huvudmanTies: 0,
  otherSchoolTies: 0,
  contactsOutsideUsers: 0,
  ...overrides,
});

describe('isDemoAddress', () => {
  it('is not a person with no address (Personer utan e-postadress): no address is no address at the demo\'s domain', () => {
    expect(isDemoAddress(null)).toBe(false);
  });

  it.each([
    'admin@demo-skola.example.com',
    'ADMIN@Demo-Skola.Example.COM',
    'a@demo-skola.example.com',
    'name+tag@demo-skola.example.com',
    'first.last@demo-skola.example.com',
  ])('is %s', (email) => {
    expect(isDemoAddress(email)).toBe(true);
  });

  it.each([
    ['another domain', 'anna@gmail.com'],
    ['a subdomain of the demo\'s', 'x@evil.demo-skola.example.com'],
    ['the demo\'s domain as a start', 'x@demo-skola.example.com.evil.org'],
    ['a domain that ends as the demo\'s does', 'x@xdemo-skola.example.com'],
    ['example.com itself', 'x@example.com'],
    ['no at', 'demo-skola.example.com'],
    ['nothing before the at', '@demo-skola.example.com'],
    ['two ats', 'a@b@demo-skola.example.com'],
    ['the domain in the local part', 'demo-skola.example.com@gmail.com'],
    ['an empty string', ''],
    ['a trailing space', 'x@demo-skola.example.com '],
    ['a trailing dot', 'x@demo-skola.example.com.'],
  ])('is not %s', (_label, email) => {
    expect(isDemoAddress(email)).toBe(false);
  });

  it('follows the domain it is given', () => {
    expect(isDemoAddress('x@probe.example.com', 'probe.example.com')).toBe(true);
    expect(isDemoAddress('x@demo-skola.example.com', 'probe.example.com')).toBe(false);
  });
});

describe('judgeDemoSchool', () => {
  it('lets the school the seed makes be reset', () => {
    expect(judgeDemoSchool(demo())).toBeNull();
  });

  it('refuses a school with the demo\'s slug and a real person: the name is what a person types, the address is not', () => {
    expect(judgeDemoSchool(demo({ emails: [...demo().emails, 'rektor@kommun.se'] }))).toEqual({ code: 'PEOPLE_OUTSIDE_THE_DEMO', count: 1 });
    // A person added with no address (Personer utan e-postadress) is not a demo person either: the school is refused, not crashed on.
    expect(judgeDemoSchool(demo({ emails: [...demo().emails, null] }))).toEqual({ code: 'PEOPLE_OUTSIDE_THE_DEMO', count: 1 });
  });

  it('counts every person outside the demo, so that the refusal says how many and not who', () => {
    const facts = demo({ emails: ['admin@demo-skola.example.com', 'a@gmail.com', 'b@school.se', 'c@hotmail.com'] });
    expect(judgeDemoSchool(facts)).toEqual({ code: 'PEOPLE_OUTSIDE_THE_DEMO', count: 3 });
  });

  it('refuses a school whose people are all real, whatever it is called', () => {
    expect(judgeDemoSchool(demo({ emails: ['a@kommun.se', 'b@kommun.se'] }))).toEqual({ code: 'PEOPLE_OUTSIDE_THE_DEMO', count: 2 });
  });

  it.each([
    ['another slug', { slug: 'riktiga-skolan' }],
    ['another name', { name: 'Riktiga skolan' }],
    ['a name with another case', { name: 'demo skola' }],
    ['a slug with another case', { slug: 'Demo-Skola' }],
    ['both another', { slug: 'x', name: 'X' }],
  ] as Array<[string, Partial<SchoolFacts>]>)('refuses %s, before it looks at anybody', (_label, overrides) => {
    expect(judgeDemoSchool(demo({ ...overrides, emails: ['a@gmail.com'] }))).toEqual({ code: 'NOT_THE_DEMO_SCHOOL' });
  });

  it('refuses an empty school: nobody in it proves nothing', () => {
    expect(judgeDemoSchool(demo({ emails: [] }))).toEqual({ code: 'NO_PEOPLE' });
  });

  it('refuses a school a huvudman owns, asks for or has in its history', () => {
    expect(judgeDemoSchool(demo({ huvudmanTies: 3 }))).toEqual({ code: 'TIED_TO_A_HUVUDMAN', count: 3 });
  });

  it('refuses a school tied to another school, because a delete cascades to the other end: by one row as by two', () => {
    expect(judgeDemoSchool(demo({ otherSchoolTies: 1 }))).toEqual({ code: 'TIED_TO_ANOTHER_SCHOOL', count: 1 });
    expect(judgeDemoSchool(demo({ otherSchoolTies: 2 }))).toEqual({ code: 'TIED_TO_ANOTHER_SCHOOL', count: 2 });
  });

  it('refuses a school that holds a contact outside the people list that may be a real person\'s, by how many and never which (g426-L-2)', () => {
    expect(judgeDemoSchool(demo({ contactsOutsideUsers: 1 }))).toEqual({ code: 'CONTACTS_OUTSIDE_THE_PEOPLE_LIST', count: 1 });
    expect(judgeDemoSchool(demo({ contactsOutsideUsers: 4 }))).toEqual({ code: 'CONTACTS_OUTSIDE_THE_PEOPLE_LIST', count: 4 });
    const text = refusalText({ code: 'CONTACTS_OUTSIDE_THE_PEOPLE_LIST', count: 2 });
    expect(text).toMatch(/^2 kontaktuppgifter utanför personlistan/);
    expect(text).toContain('Ingenting är raderat.');
    // The way back is told as it is (g718-L-4): a leave request's contact cannot be changed or removed once the request is written, so the text does not promise that it can.
    expect(text).toContain('går inte att ändra eller ta bort');
    expect(text).not.toContain('Ta bort dem i produkten');
    expect(refusalText({ code: 'CONTACTS_OUTSIDE_THE_PEOPLE_LIST', count: 1 })).toMatch(/^1 kontaktuppgift utanför personlistan/);
  });

  it('gives the reasons in the order a person would ask them', () => {
    const everything = { slug: 'x', emails: ['a@gmail.com'], contactsOutsideUsers: 1, huvudmanTies: 1, otherSchoolTies: 1 };
    expect(judgeDemoSchool(demo(everything))).toEqual({ code: 'NOT_THE_DEMO_SCHOOL' });
    expect(judgeDemoSchool(demo({ ...everything, slug: DEMO.slug }))).toEqual({ code: 'PEOPLE_OUTSIDE_THE_DEMO', count: 1 });
    expect(judgeDemoSchool(demo({ contactsOutsideUsers: 1, huvudmanTies: 1, otherSchoolTies: 1 }))).toEqual({ code: 'CONTACTS_OUTSIDE_THE_PEOPLE_LIST', count: 1 });
    expect(judgeDemoSchool(demo({ huvudmanTies: 1, otherSchoolTies: 1 }))).toEqual({ code: 'TIED_TO_A_HUVUDMAN', count: 1 });
  });

  it('judges a school against the spec it is given, not the demo\'s', () => {
    const spec = { slug: 'probe-demo', name: 'Probe demo', domain: 'probe-demo.example.com' };
    const facts = { slug: 'probe-demo', name: 'Probe demo', emails: ['a@probe-demo.example.com'], huvudmanTies: 0, otherSchoolTies: 0, contactsOutsideUsers: 0 };
    expect(judgeDemoSchool(facts, spec)).toBeNull();
    expect(judgeDemoSchool(facts)).toEqual({ code: 'NOT_THE_DEMO_SCHOOL' });
    expect(judgeDemoSchool({ ...facts, emails: ['a@demo-skola.example.com'] }, spec)).toEqual({ code: 'PEOPLE_OUTSIDE_THE_DEMO', count: 1 });
  });
});

describe('isReservedAddress and isRealContact: what outside the people list may be a real person (g426-L-2)', () => {
  it.each(['anna@example.com', 'kok@example.invalid', 'a@demo-skola.example.com', 'ADMIN@Hem.Example', 'x+tag@school.test'])('is %s a reserved address', (email) => {
    expect(isReservedAddress(email)).toBe(true);
  });

  it.each([
    ['null', null],
    ['a real provider', 'anna.andersson@gmail.com'],
    ['a look-alike', 'x@example.com.evil.org'],
    ['two ats', 'a@b@example.com'],
    // What the second @ rule decides: with it dropped the domain read is `gmail.com@x.invalid`, whose last label is reserved (found open in the review of #718).
    ['two ats with a reserved top-level name last', 'a@gmail.com@x.invalid'],
    ['the reserved name in the local part', 'example.com@gmail.com'],
    ['no at', 'example.com'],
    ['nothing before the at', '@example.com'],
    ['an empty string', ''],
  ])('is not %s a reserved address', (_label, email) => {
    expect(isReservedAddress(email)).toBe(false);
  });

  it('counts an address at a name no one reserves, a telephone number and a bare name, and nothing that is only a reserved address or nothing', () => {
    expect(isRealContact({ email: 'anna.andersson@gmail.com' })).toBe(true);
    expect(isRealContact({ email: 'kok@example.invalid', phone: '070-1234567' })).toBe(true);
    expect(isRealContact({ phone: '070-1234567' })).toBe(true);
    expect(isRealContact({ named: true })).toBe(true);
    expect(isRealContact({ email: 'kok@example.invalid' })).toBe(false);
    expect(isRealContact({ email: null, phone: null })).toBe(false);
    expect(isRealContact({})).toBe(false);
    expect(isRealContact({ email: 'not an address' })).toBe(true);
  });
});

describe('isReservedDomain', () => {
  it.each([
    'example.com',
    'EXAMPLE.ORG',
    'example.net',
    'kommun.example.org',
    'demo-skola.example.com',
    'a.b.c.example.com',
    'school.test',
    'example.invalid',
    'hem.example',
    'db.localhost',
    'test',
    'invalid',
  ])('is %s', (domain) => {
    expect(isReservedDomain(domain)).toBe(true);
  });

  it.each([
    ['a real mail provider', 'gmail.com'],
    ['a school domain', 'skola.stockholm.se'],
    ['the reserved name as the start of another', 'example.com.evil.org'],
    ['the reserved name as the end of a word', 'notexample.com'],
    ['the reserved name with a prefix in the label', 'xexample.org'],
    ['example with another top domain', 'example.co'],
    ['example with a longer top domain', 'example.comm'],
    ['example as a name on a real top domain', 'example.se'],
    ['test as the start of a real domain', 'test.com'],
    ['a real domain ending in a reserved word', 'invalid.se'],
    ['an empty domain', ''],
    ['a domain with an empty label', 'a..example.com'],
    ['a trailing dot', 'example.com.'],
    ['a leading dot', '.example.com'],
    ['a top domain alone that is not reserved', 'com'],
  ])('is not %s', (_label, domain) => {
    expect(isReservedDomain(domain)).toBe(false);
  });
});

describe('judgeDatabase', () => {
  it('lets a demo school be made in a database with no school', () => {
    expect(judgeDatabase([])).toBeNull();
  });

  it('lets it be made where every school is a made-up one, however many there are', () => {
    expect(judgeDatabase([{ domains: ['demo-skola.example.com'] }, { domains: ['example.invalid', 'kommun.example.org'] }, { domains: ['x.test'] }])).toBeNull();
  });

  it('refuses a database with one school that has one person at a real address, and counts the schools and not the people', () => {
    expect(judgeDatabase([{ domains: ['demo-skola.example.com'] }, { domains: ['example.invalid', 'gmail.com'] }])).toEqual({ code: 'DATABASE_HAS_A_REAL_SCHOOL', count: 1 });
    expect(judgeDatabase([{ domains: ['gmail.com', 'hotmail.com'] }, { domains: ['kommun.se'] }, { domains: ['example.com'] }])).toEqual({ code: 'DATABASE_HAS_A_REAL_SCHOOL', count: 2 });
  });

  it('does not count a school with nobody in it: it holds no personal data', () => {
    expect(judgeDatabase([{ domains: [] }, { domains: ['example.com'] }])).toBeNull();
  });

  it('counts a look-alike as real', () => {
    expect(judgeDatabase([{ domains: ['example.com.evil.org'] }])).toEqual({ code: 'DATABASE_HAS_A_REAL_SCHOOL', count: 1 });
    expect(judgeDatabase([{ domains: [''] }])).toEqual({ code: 'DATABASE_HAS_A_REAL_SCHOOL', count: 1 });
  });

  it('does not count a school whose people are all pseudonymised: the domain gallring writes is one of the reserved names (DEPLOYMENT §37)', () => {
    // §37 says a demo school can be seeded beside a school of pseudonymised people, because the address gallring gives a person
    // ('pseudonym-<id>@<domain>', in the SQL functions of the migrations) is on a name the guard does not count. Each half is held
    // elsewhere (probe-gallring writes the address, the tests above hold the reserved names); this holds that the two are the same
    // name: a migration that moved the domain off the reserved names would make the guard refuse such a school as a real one.
    const migrations = join(__dirname, '..', '..', 'prisma', 'migrations');
    const domains = new Set<string>();
    for (const name of readdirSync(migrations)) {
      const file = join(migrations, name, 'migration.sql');
      if (!existsSync(file)) continue;
      for (const found of readFileSync(file, 'utf8').matchAll(/'pseudonym-'\s*\|\|[^\n]*?\|\|\s*'@([^']+)'/g)) domains.add(found[1]!);
    }
    expect([...domains]).not.toHaveLength(0);
    for (const domain of domains) expect(isReservedDomain(domain)).toBe(true);
    expect(judgeDatabase([{ domains: [...domains] }])).toBeNull();
    expect(judgeDatabase([{ domains: [...domains] }, { domains: ['kommun.se'] }])).toEqual({ code: 'DATABASE_HAS_A_REAL_SCHOOL', count: 1 });
  });
});

describe('refusalText', () => {
  it('names a count and never an address, a name or an id', () => {
    for (const refusal of [
      { code: 'NOT_THE_DEMO_SCHOOL' as const },
      { code: 'NO_PEOPLE' as const },
      { code: 'PEOPLE_OUTSIDE_THE_DEMO' as const, count: 1 },
      { code: 'PEOPLE_OUTSIDE_THE_DEMO' as const, count: 4 },
      { code: 'TIED_TO_A_HUVUDMAN' as const, count: 2 },
      { code: 'TIED_TO_ANOTHER_SCHOOL' as const, count: 1 },
      { code: 'DATABASE_HAS_A_REAL_SCHOOL' as const, count: 1 },
      { code: 'DATABASE_HAS_A_REAL_SCHOOL' as const, count: 2 },
    ]) {
      const text = refusalText(refusal);
      expect(text).toMatch(/[Ii]ngenting är (raderat|skapat)/);
      expect(text).not.toMatch(/[\w.+-]+@(?!demo-skola\.example\.com)[\w.-]+/);
    }
  });

  it('counts the schools of a database in the singular and the plural', () => {
    expect(refusalText({ code: 'DATABASE_HAS_A_REAL_SCHOOL', count: 1 })).toContain('1 skola med personer');
    expect(refusalText({ code: 'DATABASE_HAS_A_REAL_SCHOOL', count: 3 })).toContain('3 skolor med personer');
  });

  it('counts in the singular and the plural', () => {
    expect(refusalText({ code: 'PEOPLE_OUTSIDE_THE_DEMO', count: 1 })).toContain('1 person i skolan har');
    expect(refusalText({ code: 'PEOPLE_OUTSIDE_THE_DEMO', count: 4 })).toContain('4 personer i skolan har');
  });
});
