import { BadRequestException, type ArgumentMetadata } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { ImportTeachersDto } from '../import/dto/import.dto';
import { hasNul, NulFreeTextPipe } from './nul-free-text.pipe';

/*
 * P4, g433 L-3: the walk that finds U+0000 and the pipe that refuses it. The HTTP answer through the real filter and the real controllers is test/nul-free-text.e2e-spec.ts.
 */

const NONE: ReadonlySet<string> = new Set();
const NUL = '\u0000';

describe('hasNul', () => {
  it('finds a NUL in a string, in a nested object and in an array at any depth', () => {
    expect(hasNul(`a${NUL}b`, NONE)).toBe(true);
    expect(hasNul({ name: `a${NUL}b` }, NONE)).toBe(true);
    expect(hasNul({ a: { b: [{ c: ['x', `y${NUL}`] }] } }, NONE)).toBe(true);
    expect(hasNul([`${NUL}`], NONE)).toBe(true);
  });

  it('finds a NUL in a key of an object, as jsonb would refuse it', () => {
    expect(hasNul({ [`a${NUL}b`]: 1 }, NONE)).toBe(true);
    expect(hasNul({ a: { [`${NUL}`]: [] } }, NONE)).toBe(true);
  });

  it('finds nothing in a text that merely looks like one: the six characters \\u0000, a backslash and the digits, an empty string, other control characters', () => {
    expect(hasNul({ note: '\\u0000', other: '', tab: 'a\tb', bell: 'a\u0007b', zero: '0', n: 0, b: false, nothing: null }, NONE)).toBe(false);
    for (const value of [null, undefined, 7, {}, [], '']) expect(hasNul(value, NONE)).toBe(false);
  });

  it('leaves the named keys of the top object to the door, and only those, and only at the top', () => {
    const lists = new Set(['rows', 'persons']);
    expect(hasNul({ rows: [{ note: `a${NUL}` }], persons: [`${NUL}`] }, lists)).toBe(false);
    expect(hasNul({ rows: [], academicYearId: `a${NUL}` }, lists)).toBe(true);
    // A key of that name deeper down is not a list of the door's.
    expect(hasNul({ meta: { rows: [`${NUL}`] } }, lists)).toBe(true);
    expect(hasNul({ rows: [`${NUL}`] }, NONE)).toBe(true);
  });

  it('walks a value nested a hundred thousand levels without overflowing the stack, and still finds the NUL at the bottom', () => {
    let deep: unknown = [`x${NUL}`];
    for (let level = 0; level < 100_000; level += 1) deep = [deep];
    expect(hasNul(deep, NONE)).toBe(true);
    let clean: unknown = ['x'];
    for (let level = 0; level < 100_000; level += 1) clean = { next: clean };
    expect(hasNul(clean, NONE)).toBe(false);
  });
});

describe('NulFreeTextPipe', () => {
  const pipe = new NulFreeTextPipe();
  const BODY: ArgumentMetadata = { type: 'body', metatype: Object };
  const refusal = (run: () => unknown): BadRequestException => {
    try {
      run();
    } catch (error) {
      return error as BadRequestException;
    }
    throw new Error('was not refused');
  };

  it('lets a request with no NUL through, as it came', () => {
    const body = { name: 'Anna' };
    expect(pipe.transform(body, BODY)).toBe(body);
    expect(pipe.transform('ek', { type: 'query', data: 'q' })).toBe('ek');
    expect(pipe.transform('a-slug', { type: 'param', data: 'slug' })).toBe('a-slug');
  });

  it('refuses a NUL in the body, the query and the path as a 400 with the code and nothing of the text', () => {
    for (const [value, metadata] of [
      [{ name: `A${NUL}` }, BODY],
      [`ek${NUL}`, { type: 'query', data: 'q' }],
      [{ q: `ek${NUL}` }, { type: 'query' }],
      [`a${NUL}`, { type: 'param', data: 'slug' }],
    ] as Array<[unknown, ArgumentMetadata]>) {
      const error = refusal(() => pipe.transform(value, metadata));
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse()).toEqual({ message: expect.stringContaining('NUL character'), code: 'TEXT_HAS_NUL_CHARACTER' });
      expect(JSON.stringify(error.getResponse())).not.toMatch(/ek|slug|Anna/);
    }
  });

  it('looks at nothing but what a route reads from the request: a custom decorator’s value is not its business', () => {
    expect(pipe.transform({ name: `A${NUL}` }, { type: 'custom' })).toEqual({ name: `A${NUL}` });
  });

  describe('an import, which has its own door for its lists', () => {
    const teacherRow = { firstName: 'Karin', lastName: 'Ek', email: 'karin.ek@example.com' };
    const dto = (over: Record<string, unknown>) => plainToInstance(ImportTeachersDto, { rows: [teacherRow], ...over });
    const META: ArgumentMetadata = { type: 'body', metatype: ImportTeachersDto };

    it('leaves the rows of an import to the door, which names them by the file’s line numbers', () => {
      expect(() => pipe.transform(dto({ rows: [teacherRow, { ...teacherRow, lastName: `E${NUL}k` }] }), META)).not.toThrow();
    });

    it('judges the rest of an import’s body, which the door does not look at', () => {
      expect(() => pipe.transform(dto({ rowNumbers: [`1${NUL}`] }), META)).toThrow(BadRequestException);
    });

    it('judges the rows of a body that is not an import’s: the door is what exempts a list, not its name', () => {
      expect(() => pipe.transform({ rows: [{ note: `a${NUL}` }] }, BODY)).toThrow(BadRequestException);
      expect(() => pipe.transform({ rows: [{ note: `a${NUL}` }] }, { type: 'body', metatype: class Other {} })).toThrow(BadRequestException);
    });

    it('leaves the persons of the roster’s untyped body to its door, and judges the rest of that body', () => {
      expect(() => pipe.transform({ persons: [{ givenName: `A${NUL}` }] }, BODY)).not.toThrow();
      expect(() => pipe.transform({ persons: [], source: `a${NUL}` }, BODY)).toThrow(BadRequestException);
      // A typed body that has a list called persons is nobody's door.
      expect(() => pipe.transform({ persons: [`${NUL}`] }, { type: 'body', metatype: class Typed {} })).toThrow(BadRequestException);
    });

    it('judges the query of an import, whatever the body', () => {
      expect(() => pipe.transform(`x${NUL}`, { type: 'query', data: 'x' })).toThrow(BadRequestException);
    });
  });
});
