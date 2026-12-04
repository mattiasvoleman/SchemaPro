import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * WHAT DEPLOYMENT.md §47.5 TELLS THE OPERATOR TO ANALYSE, HELD TO WHAT MAKES A REMOVAL SLOW (E5a, the removal's 120 s).
 *
 * A year or a class removed takes each of its lessons with it, and each lesson's rows by key: the register's rows (AttendanceRecords) among them, one for each pupil and lesson where the
 * school keeps a register on every lesson. Where that table has no statistics the planner reads the whole table for each lesson that goes: 58 s at 12 classes, four times as long for each doubling
 * (measured, Postgres 17.11, `jit = off`), and the removal's 120 s are not enough at 24. §47.5 named four tables to analyse and not that one. Reads a file and imports nothing from src/ (a spec that
 * imports no mutated file is no slice's).
 */
const text = readFileSync(join(__dirname, '..', 'docs', 'DEPLOYMENT.md'), 'utf8').replace(/\s+/g, ' ');
const section = text.slice(text.indexOf('### 47.5 If a big write or removal is slow anyway'), text.indexOf('## 48.'));

describe('docs/DEPLOYMENT.md §47.5 on a removal that is slow anyway', () => {
  it('has a section to read', () => {
    expect(section.length).toBeGreaterThan(500);
  });

  it('reads the statistics of the register, and analyses it, besides the lessons and their children', () => {
    expect(section).toContain("'MasterLessons', 'AttendanceRecords')");
    expect(section).toContain('and `AttendanceRecords`** as the owner');
  });
});
