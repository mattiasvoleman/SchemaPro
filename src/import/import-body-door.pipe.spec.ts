import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import { PIPES_METADATA } from '@nestjs/common/constants';
import { Ss12000Controller } from '../integration/integration.controller';
import { ImportController } from './import.controller';
import { DOOR_MAX_ROWS, ImportBodyDoor, ROSTER_FIELDS } from './import-body-door.pipe';
import { pristine } from '../../test/utils/pristine-source';

const door = new ImportBodyDoor();
const BODY = { type: 'body' } as const;
const messageOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).message;
  }
  throw new Error('the door let it through');
};
const row = (over: Record<string, unknown> = {}) => ({ firstName: 'Anna', lastName: 'Berg', email: 'anna@skola.example', phone: '070-123 45 67', ...over });

describe('ImportBodyDoor: no personnummer and no NUL in any value of an import (g383-O-1, g433-L-3)', () => {
  it('lets a clean import through as it is, the same object', () => {
    const body = { rows: [row(), row({ firstName: 'Bo' })], rowNumbers: [2, 3] };
    expect(door.transform(body, BODY)).toBe(body);
  });

  it.each([
    ['a personnummer with a hyphen', '19900101-1234'],
    ['ten digits with a hyphen', '900101-1234'],
    ['twelve digits without', '199001011234'],
    ['a samordningsnummer (day plus 60)', '19900161-1234'],
    ['a TF number', '19900103TF01'],
    ['a TF number in lower case with a blank', '19900103 tf 01'.replace(' tf ', ' tf')],
    ['a number in a sentence', 'Se även 900101-1234 i pärmen'],
    ['a number with a no-break space', '900101 1234'],
    ['a number in fullwidth digits', '９００１０１-１２３４'],
  ])('refuses %s in any field, by row and never by value', (_what, value) => {
    for (const field of ['note', 'firstName', 'email', 'name', 'className']) {
      const body = { rows: [row(), row({ [field]: value })] };
      const message = messageOf(() => door.transform(body, BODY));
      expect(message).toMatch(/^Rad 2 har något som ser ut som ett personnummer eller ett TF-nummer\./);
      // The sentence has no digit run of the number, whatever its spelling: nothing is echoed.
      expect(message).not.toMatch(/\d{4}/);
      expect(message).not.toContain(value);
    }
  });

  it('names the rows by the numbers of the file when it sends them, and by position when it does not', () => {
    const bad = row({ note: '900101-1234' });
    expect(messageOf(() => door.transform({ rows: [row(), bad, row(), bad], rowNumbers: [2, 3, 4, 7] }, BODY))).toMatch(/^Raderna 3 och 7 har /);
    expect(messageOf(() => door.transform({ rows: [row(), bad, row(), bad] }, BODY))).toMatch(/^Raderna 2 och 4 har /);
    // A position without a number (a list shorter than rows) falls back to its place.
    expect(messageOf(() => door.transform({ rows: [row(), bad], rowNumbers: [5] }, BODY))).toMatch(/^Rad 2 har /);
  });

  it('lists at most twenty rows and counts the rest, in the order of the file', () => {
    const rows = Array.from({ length: 34 }, () => row({ note: '900101-1234' }));
    const message = messageOf(() => door.transform({ rows }, BODY));
    // The number twenty is written out: a regex built from DOOR_MAX_ROWS follows the constant to twenty-one (g677 L-1).
    expect(DOOR_MAX_ROWS).toBe(20);
    expect(message).toMatch(/^Raderna 1, 2, [0-9, ]+, 20 och 14 till har /);
    expect(message.length).toBeLessThan(400);
  });

  it('looks four levels into a row, and no further: a number at the fourth is refused and one at the fifth is not (g677 L-1)', () => {
    const nested = (levels: number, value: string): unknown => (levels === 0 ? value : { inner: nested(levels - 1, value) });
    expect(messageOf(() => door.transform({ rows: [nested(4, '900101-1234')] }, BODY))).toMatch(/^Rad 1 har något som ser ut som ett personnummer/);
    expect(() => door.transform({ rows: [nested(5, '900101-1234')] }, BODY)).not.toThrow();
  });

  it('names a row once, however many of its values are numbers', () => {
    const message = messageOf(() => door.transform({ rows: [row({ note: '900101-1234', firstName: '19900101-1234' })] }, BODY));
    expect(message).toMatch(/^Rad 1 har /);
  });

  it('looks in a list inside a row too, to a depth, as a row of a timplan or a requirement may carry one', () => {
    const body = { rows: [{ label: 'x', cells: [{ hours: 2, note: '900101-1234' }], codes: ['A', ['19900101-1234']] }] };
    expect(messageOf(() => door.transform(body, BODY))).toMatch(/^Rad 1 har något som ser ut som ett personnummer/);
  });

  it('refuses a NUL in any value, by row, with its own sentence, and a personnummer first when a file has both', () => {
    const nul = row({ note: 'a\u0000b' });
    expect(messageOf(() => door.transform({ rows: [row(), nul] }, BODY))).toBe(
      'Rad 2 har ett nolltecken (U+0000), som databasen inte kan spara. Ingenting har lästs in. Ta bort tecknet ur filen och läs in den igen.',
    );
    const both = { rows: [nul, row({ note: '900101-1234' })] };
    expect(messageOf(() => door.transform(both, BODY))).toMatch(/^Rad 2 har något som ser ut som ett personnummer/);
  });

  it('does not take a date, a period, a time, a phone number written with hyphens or a name for a personnummer', () => {
    const body = {
      rows: [
        row({ note: '2026-08-17' }),
        row({ note: '2026-08-17-2026-12-18' }),
        row({ note: '2026-08-17 2026-12-18' }),
        row({ note: '08:00-08:40' }),
        row({ phone: '08-123 456 78' }),
        row({ phone: '+46 70 123 45 67' }),
        row({ firstName: 'Ö'.repeat(60) }),
        row({ note: 'Grupp 7A, sal 112, 2 x 40 min' }),
      ],
    };
    expect(door.transform(body, BODY)).toBe(body);
  });

  it('lets a bare telephone number through in a phone field, as the browser does, and nowhere else (isBareTelephone)', () => {
    // More than half of the numbers that begin 070 read as a date and four digits: the browser holds no row back for one in the telephone column (web/lib/column-mapping.ts),
    // so a file with them imports today and the door must not refuse the whole file for them.
    const bare = { rows: [row({ phone: '0701234567' }), row({ phone: '070 123 45 67' }), row({ phone: '0709012345' }), row({ phone: '0812345678' })] };
    expect(door.transform(bare, BODY)).toBe(bare);
    // Another field is no telephone field; a number that is not the national form is a personnummer in the phone field too; a NUL is a NUL anywhere.
    for (const dirty of [row({ note: '0701234567' }), row({ phone: '900101-1234' }), row({ phone: '9001011234' }), row({ phone: '19900101-1234' }), row({ phone: '0701234567 ' + '900101-1234' })]) {
      expect(messageOf(() => door.transform({ rows: [dirty] }, BODY))).toMatch(/^Rad 1 har något som ser ut som ett personnummer/);
    }
    expect(messageOf(() => door.transform({ rows: [row({ phone: '070123\u00004567' })] }, BODY))).toMatch(/^Rad 1 har ett nolltecken/);
  });

  it('is a door on the body only, and on a body that has rows', () => {
    const dirty = { rows: [row({ note: '900101-1234' })] };
    expect(door.transform(dirty, { type: 'query' })).toBe(dirty);
    expect(door.transform(dirty, { type: 'custom' })).toBe(dirty);
    expect(door.transform(null, BODY)).toBeNull();
    expect(door.transform('900101-1234', BODY)).toBe('900101-1234');
    const noRows = { note: '900101-1234' };
    expect(door.transform(noRows, BODY)).toBe(noRows);
  });

  it('is on every route of the import controller, as the controller\'s own pipe', () => {
    const pipes = Reflect.getMetadata(PIPES_METADATA, ImportController) as unknown[];
    expect(pipes).toContain(ImportBodyDoor);
  });
});

describe('ImportBodyDoor on the SS12000 roster: a body with persons is looked at as a body with rows (g677-L-2)', () => {
  const person = (over: Record<string, unknown> = {}) => ({ givenName: 'Anna', familyName: 'Berg', email: 'anna@skola.example', groupDisplayName: '7A', responsibleEmails: ['vh@skola.example'], ...over });

  it('lets a clean roster through as it is, and a body with neither rows nor persons', () => {
    const body = { persons: [person(), person({ givenName: 'Bo' })] };
    expect(door.transform(body, BODY)).toBe(body);
    const other = { somethingElse: [person({ givenName: '900101-1234' })] };
    expect(door.transform(other, BODY)).toBe(other);
  });

  it.each([
    ['a personnummer in a name', { givenName: '900101-1234' }],
    ['a personnummer with its century in a family name', { familyName: '19900101-1234' }],
    ['a TF number in a class name', { groupDisplayName: '19900103TF01' }],
    ['a personnummer in an address of a guardian, in the list inside the person', { responsibleEmails: ['vh@skola.example', '9001011234'] }],
  ])('refuses %s, by the place in the list and never by value', (_what, over) => {
    const message = messageOf(() => door.transform({ persons: [person(), person(over)] }, BODY));
    expect(message).toMatch(/^Post 2 har något som ser ut som ett personnummer eller ett TF-nummer\. Rastra sparar inga personnummer, så ingenting har lästs in\. Ta bort uppgiften och skicka listan igen\.$/);
    expect(message).not.toMatch(/\d{4}/);
  });

  it('refuses a NUL in a class name or a name with its own sentence, and counts places in the list', () => {
    expect(messageOf(() => door.transform({ persons: [person({ groupDisplayName: '7\u0000A' })] }, BODY))).toBe(
      'Post 1 har ett nolltecken (U+0000), som databasen inte kan spara. Ingenting har lästs in. Ta bort tecknet och skicka listan igen.',
    );
    const bad = person({ givenName: 'An\u0000na' });
    expect(messageOf(() => door.transform({ persons: [person(), bad, person(), bad] }, BODY))).toMatch(/^Posterna 2 och 4 har ett nolltecken/);
  });

  it('sends the place of the refusal as the web\'s sentence takes it: the first twenty, how many in all, how many are not listed, and where the list came from', () => {
    const bad = (n: number) => Array.from({ length: n }, () => person({ givenName: 'An\u0000na' }));
    const response = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        return (error as BadRequestException).getResponse();
      }
      throw new Error('the door let it through');
    };
    expect(response(() => door.transform({ persons: bad(23) }, BODY))).toEqual(
      expect.objectContaining({
        code: 'IMPORT_NUL_CHARACTER',
        params: { rows: Array.from({ length: DOOR_MAX_ROWS }, (_, i) => i + 1).join(', '), last: '', count: 23, more: 3, source: 'ROSTER' },
      }),
    );
    expect(response(() => door.transform({ rows: [row(), row({ note: '900101-1234' })] }, BODY))).toEqual(
      expect.objectContaining({ code: 'IMPORT_PERSONAL_NUMBER', params: { rows: '2', last: '', count: 1, more: 0, source: 'FILE' } }),
    );
    // Two or more rows, all listed: the last is apart, for the "and" of each language. A list cut off at the twenty-first ends in "and N more" instead.
    expect(response(() => door.transform({ persons: bad(3) }, BODY))).toEqual(
      expect.objectContaining({ params: { rows: '1, 2', last: '3', count: 3, more: 0, source: 'ROSTER' } }),
    );
    expect(response(() => door.transform({ persons: bad(DOOR_MAX_ROWS) }, BODY))).toEqual(
      expect.objectContaining({
        params: { rows: Array.from({ length: DOOR_MAX_ROWS - 1 }, (_, i) => i + 1).join(', '), last: String(DOOR_MAX_ROWS), count: DOOR_MAX_ROWS, more: 0, source: 'ROSTER' },
      }),
    );
  });

  it('keeps the file\'s own wording for a body with rows', () => {
    expect(messageOf(() => door.transform({ rows: [row({ note: '900101-1234' })] }, BODY))).toMatch(/^Rad 1 har .* Ta bort uppgiften ur filen och läs in den igen\.$/);
  });

  it('judges both lists when a body has both: an empty `rows` beside `persons` hides nobody (the roster route reads `persons` and ignores `rows`)', () => {
    const person = (over: Record<string, unknown> = {}) => ({ givenName: 'Anna', email: 'anna@skola.example', ...over });
    for (const rows of [[], [row()], 'x', null]) {
      expect(messageOf(() => door.transform({ rows, persons: [person({ givenName: '900101-1234' })] }, BODY))).toMatch(/^Post 1 har något som ser ut som ett personnummer/);
      expect(messageOf(() => door.transform({ rows, persons: [person({ groupDisplayName: '7\u0000A' })] }, BODY))).toMatch(/^Post 1 har ett nolltecken/);
    }
    // And the file's rows are judged beside clean persons, by the file's own wording.
    expect(messageOf(() => door.transform({ rows: [row({ note: '900101-1234' })], persons: [person()] }, BODY))).toMatch(/^Rad 1 har /);
    const clean = { rows: [row()], persons: [person()] };
    expect(door.transform(clean, BODY)).toBe(clean);
  });

  it('looks at the five fields the roster stores and at no other: a person\'s id that reads as a personnummer by chance is no refusal', () => {
    const person = (over: Record<string, unknown> = {}) => ({ givenName: 'Anna', email: 'anna@skola.example', ...over });
    // A UUID v4 that holds a date and four digits (198001011234 after the first group), as one in every 750 does.
    const unlucky = '19800101-1234-4a5b-8c9d-0e1f2a3b4c5d';
    const withIds = { persons: [person({ id: unlucky, externalId: unlucky, meta: { uuid: unlucky } })] };
    expect(door.transform(withIds, BODY)).toBe(withIds);
    // The five fields that are stored are still judged, an id beside them or not.
    for (const field of ['givenName', 'familyName', 'email', 'groupDisplayName']) {
      expect(messageOf(() => door.transform({ persons: [person({ id: unlucky, [field]: '900101-1234' })] }, BODY))).toMatch(/^Post 1 har /);
    }
    expect(messageOf(() => door.transform({ persons: [person({ id: unlucky, responsibleEmails: ['vh@skola.example', '9001011234'] })] }, BODY))).toMatch(/^Post 1 har /);
    // A list item that is no object (a string with a personnummer) is judged as it is.
    expect(messageOf(() => door.transform({ persons: ['900101-1234'] }, BODY))).toMatch(/^Post 1 har /);
  });

  it('is on the roster route as its own pipe, and on no other route of that controller', () => {
    const pipesOf = (name: string): unknown[] => (Reflect.getMetadata(PIPES_METADATA, (Ss12000Controller.prototype as unknown as Record<string, () => unknown>)[name]!) as unknown[] | undefined) ?? [];
    expect(pipesOf('importPersons')).toContain(ImportBodyDoor);
    const others = Object.getOwnPropertyNames(Ss12000Controller.prototype).filter((name) => name !== 'constructor' && name !== 'importPersons');
    expect(others.length).toBeGreaterThan(5);
    for (const name of others) expect(pipesOf(name)).not.toContain(ImportBodyDoor);
  });
});

describe('the door judges the fields of a roster person that importPersons reads, and no others (g718b N-2)', () => {
  const read = (file: string): string => readFileSync(pristine(join(__dirname, '..', 'integration', file)), 'utf8');
  const fieldsOf = (text: string, pattern: RegExp): string[] => [...new Set([...text.matchAll(pattern)].map((match) => match[1] as string))].sort();

  it('lists the fields Ss12000Service.importPersons reads from a person: a sixth read there is a sixth to judge here', () => {
    const source = read('ss12000.service.ts');
    const start = source.indexOf('async importPersons(');
    expect(start).toBeGreaterThan(0);
    // The method ends at the first line that is only its closing brace, at the indentation of a method.
    const end = source.indexOf('\n  }\n', start);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end);
    const names = fieldsOf(body, /\bperson\??\.(\w+)/g);
    expect(names.length).toBeGreaterThan(0);
    expect(names).toEqual([...ROSTER_FIELDS].sort());
  });

  it('lists the fields the controller says a person carries', () => {
    const source = read('integration.controller.ts');
    const start = source.indexOf('persons?: Array<{');
    expect(start).toBeGreaterThan(0);
    const block = source.slice(start, source.indexOf('}>', start));
    expect(fieldsOf(block, /\b(\w+)\??:/g).filter((name) => name !== 'persons')).toEqual([...ROSTER_FIELDS].sort());
  });
});
