import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * WHAT THE DOCUMENT SAYS A TA IN COSTS, HELD TO WHAT IS MEASURED (Väg A, write-batch.ts).
 *
 * docs/schedule-editing.md gave a write 39 to 53 statements and 80 writes some 108 s at the production database's 20 ms, in the present tense, in the paragraph above the one that says what a write
 * costs after Väg A (6 to 12 statements, and 28 s for 80 lessons put back in Direkt in the review g584's measurement). Two paragraphs that disagree about the same thing are read as one. The first
 * says it is the figure before Väg A. Reads a file and imports nothing from src/ (a spec that imports no mutated file is no slice's).
 */
const text = readFileSync(join(__dirname, '..', 'docs', 'schedule-editing.md'), 'utf8').replace(/\s+/g, ' ');

describe('docs/schedule-editing.md on what a Ta in costs', () => {
  it('calls the old figures old: the 39 to 53 statements and the 108 s are those before Väg A', () => {
    expect(text).toContain('**Ta ins tid före Väg A**');
    expect(text).not.toContain('som vid 20 ms tar cirka 108 s i det dyraste fallet');
    expect(text).toContain('som vid 20 ms tog cirka 108 s i det dyraste fallet före Väg A');
  });
});
