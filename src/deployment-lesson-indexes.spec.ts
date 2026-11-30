import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * DEPLOYMENT.md §46 (the indexes under a lesson's teachers, classes and pupils, 20270319090000) HOLDS WHAT WAS MEASURED (omgång 15, E9).
 *
 * The section first said that the time was the same "with none" statistics, rolled back with a plain `DROP INDEX` (which closes the
 * table to every later reader and writer behind a long read: 5 s of a 6 s read), and took up a migration whose client was stopped
 * with `--rolled-back` (which fails with 42P07 once the server has finished the file: it goes on without the client). These hold the
 * three things the review measured; the rest of the section is prose.
 *
 * It reads one file and imports nothing from src/, so Stryker's sandbox needs none of them.
 */

const deployment = readFileSync(join(__dirname, '..', 'docs', 'DEPLOYMENT.md'), 'utf8');
const start = deployment.indexOf('\n## 46. ');
const end = deployment.indexOf('\n## 47. ', start);
const section = deployment.slice(start, end === -1 ? undefined : end);
const flat = section.replace(/\s+/g, ' ');

describe('DEPLOYMENT.md §46 says what the indexes under a lesson do and how to take them up and back', () => {
  it('has the section', () => {
    expect(start).toBeGreaterThan(0);
    expect(section).toContain('### 46.3 Rolling back');
  });

  it('rolls the three indexes back with DROP INDEX CONCURRENTLY, one at a time', () => {
    for (const table of ['Teachers', 'Groups', 'Students']) {
      expect(section).toContain(`DROP INDEX CONCURRENTLY "CalendarLesson${table}_calendarLessonId_schoolId_idx"`);
    }
    expect(section).not.toMatch(/^DROP INDEX "/m);
  });

  it('takes a migration whose client was stopped up by reading the catalogue first, and names --applied and 42P07', () => {
    expect(flat).toContain('If the client is stopped');
    expect(flat).toContain('resolve --applied 20270319090000_');
    expect(flat).toContain('42P07');
  });

  it('does not say that the time is the same where nothing has been analysed', () => {
    expect(flat).not.toContain('and with none (rows just written) the time was the same');
    expect(flat).toContain('never been analysed');
  });
});
