import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * WHAT THE DOCUMENT PROMISES OF A TA IN'S MEMORY AND A COLLEAGUE'S CHANGE (Väg A, write-batch.ts), held to what was measured.
 *
 * A fact a Ta in keeps is the answer as of the lesson that first read it. One fact a colleague changes is seen by the lessons that read it after the change, which is a moment the hand edit
 * road has too. Two facts changed in turn that are read for the first time at different lessons are seen as of two moments at once: a room made too small after an earlier lesson read it, and
 * then the closure of a later lesson's teacher taken away, gave a lesson laid in the room that every moment of the hand edit's road refused (the room's seats, or the closure; 17 of 18 worlds of
 * the review g584). The document may not say "never an answer no moment gives". Reads a file and imports nothing from src/ (a spec that imports no mutated file is no slice's).
 */
const text = readFileSync(join(__dirname, '..', 'docs', 'schedule-editing.md'), 'utf8').replace(/\s+/g, ' ');

describe('docs/schedule-editing.md on Ta in and a colleague who changes something meanwhile', () => {
  it('does not promise an answer some moment gives, when two facts change in turn', () => {
    expect(text).not.toContain('aldrig ett som ingen tidpunkt ger');
    expect(text).toContain('kan svaret vara ett som inget ögonblick ger');
  });
});
