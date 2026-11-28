import { BadRequestException } from '@nestjs/common';
import { requireVersionName } from './schedule-version-name';

/*
 * Namnet på en version som en människa har skrivit (E9, g518 L-7): trimmat, och ett namn som inte syns är inget namn.
 */
describe('requireVersionName', () => {
  it('trims the name and keeps what is inside it', () => {
    expect(requireVersionName('  Före vårjusteringar  ')).toBe('Före vårjusteringar');
    expect(requireVersionName('A  B')).toBe('A  B');
  });

  it.each<[string, string]>([
    ['nothing', ''],
    ['blanks', '  \t '],
    ['a no-break space', '\u00A0'],
    ['a zero-width space', '\u200B'],
    ['zero-width joiners and a byte order mark', '\u200D\u200C\uFEFF'],
    ['a word joiner and blanks', ' \u2060 '],
    ['a soft hyphen', '\u00AD'],
    ['left-to-right marks', '\u200E\u200F'],
    ['the blank braille pattern', '\u2800'],
    ['hangul fillers', '\u115F\u1160\u3164\uFFA0'],
    ['khmer inherent vowels and a grapheme joiner', '\u17B4\u17B5\u034F'],
  ])('refuses a name of %s: it would look like no name in the list', (_what, name) => {
    expect(() => requireVersionName(name)).toThrow(BadRequestException);
  });

  it('refuses a NUL character, which Postgres text cannot hold', () => {
    expect(() => requireVersionName('Före\u0000lovet')).toThrow(BadRequestException);
  });

  it('takes a name that has one visible character among the invisible ones', () => {
    expect(requireVersionName('\u200B1\u200B')).toBe('\u200B1\u200B');
  });

  it('takes an emoji, which is a letter to the eye', () => {
    expect(requireVersionName('📅')).toBe('📅');
  });
});
