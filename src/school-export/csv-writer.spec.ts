import { cell, clockOf, csvLine, dayOf, instantOf, neutralizeFormula } from './csv-writer';

/*
 * The cells of an export that a spreadsheet would read as a formula, and how the columns' values are written as text. The files as a
 * whole are held to the web's writers byte for byte in csv-files.spec.ts.
 */

describe('neutralizeFormula', () => {
  it('gives a leading apostrophe to what a spreadsheet would compute, whatever stands before it', () => {
    for (const value of ['=SUM(A1)', '+46 70 123', '-1+1', '@kalle', '  =1+1', '\t', '\r', "'=1"]) {
      expect(neutralizeFormula(value)).toBe(`'${value}`);
    }
  });

  it('leaves numbers, Swedish decimals and ordinary text as they are', () => {
    for (const value of ['', '-5', '+5', ' -5 ', '-12,5', '-12,55', '3,5', '9A', "'citat"]) {
      expect(neutralizeFormula(value)).toBe(value);
    }
  });

  it('quotes a cell that holds a line feed alone', () => {
    expect(csvLine(['a\nb'])).toBe('"a\nb"\r\n');
  });

  it('is what a line writes, quoted where the cell holds a separator', () => {
    expect(csvLine(['=a;b', 'c"d'])).toBe('"\'=a;b";"c""d"\r\n');
  });
});

describe('the text of a column', () => {
  it('writes nothing for no value, and every other value as it reads', () => {
    expect([cell(null), cell(undefined), cell(0), cell(false), cell(12n), cell('x')]).toEqual(['', '', '0', 'false', '12', 'x']);
  });

  it('writes a date as its day, an instant to the second and a time of day as hours, minutes and seconds', () => {
    expect(dayOf(new Date('2026-08-17T00:00:00Z'))).toBe('2026-08-17');
    expect(instantOf(new Date('2026-11-05T09:30:00.123Z'))).toBe('2026-11-05T09:30:00Z');
    expect(clockOf(new Date('1970-01-01T08:15:30Z'))).toBe('08:15:30');
    expect([dayOf(null), instantOf(undefined), clockOf(null)]).toEqual(['', '', '']);
  });
});
