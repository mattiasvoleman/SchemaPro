import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * EVERY WRITER OF THE GRUNDSCHEMA'S LESSONS WAITS FOR THE YEAR'S LOCK, OR SAYS WHY IT NEED NOT (Väg A, write-batch.ts).
 *
 * A Ta in holds the year's lock exclusively (lockYearForRegeneration) and keeps the year's lessons in memory for its whole transaction: it reads them once and puts in its
 * own writes. That is only the same answer as reading them again for every lesson if nobody else writes the year's lessons meanwhile, and what makes it so is that every
 * writer takes the year's lock first (a hand edit the shared side, lockYearForGrundschemaEdit) and so waits for the Ta in. A writer that does not wait changes a room
 * or a time under a Ta in that has already read it, and the Ta in then lays a lesson where one stands (the room optimization's apply was such a writer until it took the
 * lock). This reads src/ (not the specs) and fails on a file that writes a MasterLesson (the same test as lesson-write-refusals.inventory.spec.ts) and neither calls one
 * of the lock functions below nor stands in EXCUSED with the reason it need not.
 */

const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src');

const WRITE_CALL = /\bmasterLesson\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/;
const WRITE_SQL = /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"MasterLessons"/i;
/** The functions that take the year's lock (src/optimization/regeneration-lock.ts), the share or the exclusive side. */
const YEAR_LOCK = /\b(lockYearForGrundschemaEdit|lockYearsOfLessonsForGrundschemaEdit|lockYearForRegeneration|lockYearForCandidateApply)\s*\(/;

/** A writer that takes no year lock itself, and the lock that does the same for it. */
const EXCUSED: Record<string, string> = {
  'src/publication/draft.service.ts': 'holds the school’s publication lock exclusively (enterPublication), which every writer takes shared first (enterGrundschemaWrite), a Ta in too',
  'src/publication/draft-discard.ts': 'the same: a discard of a draft is made under the exclusive publication lock (draft.service.ts)',
  'src/calendar/tray-rows.ts': 'writes the calendar note only, as a step of a restore or of the hand edit’s Ångra (which hold the year) and of a publication or a discard (the exclusive publication lock)',
  'src/teacher-handover/teacher-handover.placements.ts': 'called only from inside a step of a handover or of *Ångra allt*, after enterStep has taken the year’s lock',
  'src/teacher-handover/teacher-handover.step.ts': 'a step of a handover: enterStep (teacher-handover.run.ts), the step’s first statement, takes the year’s lock exclusively (lockYearForRegeneration)',
  'src/teacher-handover/teacher-handover.undo.ts': 'the same, a step of *Ångra allt*',
  'src/calendar/restore-halves.ts': 'a step of a restore (schedule-versions.service.ts), which holds the year exclusively when it is called',
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '__fixtures__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(?:spec|e2e-spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}

const writers = sources(SRC)
  .map((path) => ({ file: relative(ROOT, path), text: readFileSync(path, 'utf8') }))
  .filter(({ text }) => WRITE_CALL.test(text) || WRITE_SQL.test(text));

describe('the writers of the grundschema’s lessons and the year’s lock', () => {
  it.each(writers.map(({ file }) => file))('%s waits for the year’s lock, or is excused with the lock that holds it off', (file) => {
    const { text } = writers.find((entry) => entry.file === file)!;
    if (EXCUSED[file] !== undefined) return;
    expect(YEAR_LOCK.test(text)).toBe(true);
  });
});
