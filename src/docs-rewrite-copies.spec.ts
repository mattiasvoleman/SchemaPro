import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What the documents say of the write of a lesson's participants onto the cancelled rows a publication adopts (E9, #561, g561): the number of statements is the code's, and the manual
 * does not say "ställs den in igen" (cancelled again) of a row whose cancellation is taken back.
 */
const read = (path: string): string => readFileSync(join(__dirname, '..', path), 'utf8');
const flat = (text: string): string => text.replace(/\s+/g, ' ');

describe('the documents on rewriteCopies', () => {
  it('says "five statements and two SET LOCAL for a chunk", as many as the code sends, and not "eight whatever the number of rows"', () => {
    const doc = flat(read('docs/schedule-editing.md'));
    const sentence = doc.slice(doc.indexOf('Kopian skrivs av `rewriteCopies`'), doc.indexOf('Kopian skrivs av `rewriteCopies`') + 700);
    expect(sentence).toContain('Kopian skrivs av `rewriteCopies`');
    expect(sentence).not.toContain('åtta mängduttalanden vilket antal rader det än är');
    const code = read('src/calendar/lesson-audience.ts');
    const chunk = /const COPY_CHUNK = ([\d_]+);/.exec(code)![1]!.replace(/_/g, '');
    expect(sentence).toContain(`${chunk.slice(0, -3)} ${chunk.slice(-3)} rader`);
    // The code: one choice of rows and at most four writes (groups off and on, pupils off and on) for a chunk.
    expect((code.match(/\$executeRaw\(Prisma\.sql`/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect(sentence).toContain('högst fyra skrivningar');
  });

  it('does not say that a cancelled row that is given the lesson\'s participants is "cancelled again" when its cancellation is taken back', () => {
    const manual = flat(read('docs/manual/anvandarmanual.html'));
    expect(manual).toContain('tas inställningen tillbaka har raden rätt publik');
    expect(manual).not.toContain('ställs den in igen har den rätt publik');
  });
});
