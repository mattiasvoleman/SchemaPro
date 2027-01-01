import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_DAYS } from '../family/family-coming.service';

/**
 * The daily summary tells of the days the family's list opens with. The number is the gateway's (DEFAULT_DAYS) and stands as a literal in the job's SQL, which
 * is a migration: this holds the two together. A later migration that replaces app.coming_digest moves the path here.
 */
describe("the daily summary's window", () => {
  const sql = readFileSync(join(__dirname, '../../prisma/migrations/20270425100000_kommandes_dagliga_sammanfattning/migration.sql'), 'utf8');

  it("is today and the days after that the family's list shows when no end is named", () => {
    const bounds = [...sql.matchAll(/BETWEEN p_day AND p_day \+ (\d+)/g)].map((match) => Number(match[1]));
    // The old date and the new one; the laid exams' own year ahead is the list's furthest, and not the window.
    expect(bounds.filter((days) => days !== 365)).toEqual([DEFAULT_DAYS - 1, DEFAULT_DAYS - 1]);
  });
});
