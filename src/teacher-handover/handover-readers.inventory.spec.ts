import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * WHO READS A POST'S TEACHER, AND WHETHER THEY KNOW IT HAS NOT ALWAYS BEEN THE SAME ONE.
 *
 * A handover changes the post at once and keeps what the post was before the date in "TeacherHandoverPosts" (20270413090000), while the lessons before the
 * date keep the earlier teacher on their own rows. Every reader of a post goes on working, and that is the risk: a reader nobody moved counts a half before
 * the date as somebody else's lesson (the post is short, and Generera lays it again), or charges the successor for weeks they did not teach. So this spec
 * reads src/ (not the specs) and fails on
 *
 *  1. a file that reads or writes "TeachingRequirements" that nobody has classified below;
 *  2. a file classified DATED that does not read the history, or that names no `proof`: a spec that asks it the same school with and without a row in
 *     "TeacherHandoverPosts" and gets another answer;
 *  3. a file classified HANDS_ON that does not select the history's count, which the DATED reader it hands the posts to asks by;
 *  4. a file that counts lessons against posts (coveringGroups and the rest) that nobody has classified among the counters.
 *
 * DATED: the answer depends on who had the post when, and the file reads the history. HANDS_ON: it reads the posts for a DATED reader. CURRENT: it wants
 * the post as it is today, on purpose. NONE: what it asks about the post has nothing to do with its teachers. WRITES: it writes posts; a change by hand
 * applies from the last handover's date, which the history keeps without the writer doing anything.
 */

const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src');

type Basis = 'DATED' | 'HANDS_ON' | 'CURRENT' | 'NONE' | 'WRITES';

const POSTS: Record<string, { basis: Basis; why: string; proof?: string }> = {
  'src/staffing/load-input.ts': { basis: 'DATED', why: 'the one reader of the load: a handed-over post is split at its dates (requirements and pastRequirements)', proof: 'src/teacher-handover/handover-load-split.spec.ts' },
  'src/optimization/optimization-proxy.service.ts': { basis: 'DATED', why: 'Generera and Håll resten count the preserved lessons against their posts: a half before the date is the successor’s place', proof: 'src/optimization/optimization-proxy.start.spec.ts' },
  'src/requirement-placements/requirement-placements.service.ts': { basis: 'DATED', why: 'the week of förläggningar, a post’s read and save, and the block judge’s locks count the kept lessons the same way', proof: 'src/requirement-placements/requirement-placements.service.spec.ts' },
  'src/board-tray/board-tray.service.ts': { basis: 'DATED', why: 'the tray’s bricks are the post’s lessons less the ones standing, a half before the date among them', proof: 'src/board-tray/board-tray.service.spec.ts' },
  'src/calendar/master-lessons.service.ts': { basis: 'DATED', why: 'the shared post’s warning counts its lessons by teacher; the other reads are the post’s block, rules and names', proof: 'src/calendar/master-lessons.service.spec.ts' },

  'src/requirement-placements/block-placement-judge.ts': { basis: 'HANDS_ON', why: 'a block’s members, whose lessons RequirementPlacementsService.locksOf counts' },

  'src/teacher-handover/teacher-handover.placements.ts': { basis: 'CURRENT', why: 'the post’s id and block when a förläggning is taken away, and whether the teacher its row names is on the post again before it is laid back' },
  'src/teacher-handover/teacher-handover.service.ts': { basis: 'DATED', why: 'the list of posts that change teacher ahead reads the history; the preview takes the posts the leaver has now, their load from readLoadInput’s split posts', proof: 'src/teacher-handover/teacher-handover.service.spec.ts' },
  'src/teacher-handover/teacher-handover.job.ts': { basis: 'CURRENT', why: 'the posts as they are when the run starts, to put them in groups; a run’s own view names the posts it left' },
  'src/teacher-handover/teacher-handover.step.ts': { basis: 'WRITES', why: 'the handover’s own write: it keeps what a post was in the history and changes the post, in one transaction; the load it judges by is readLoadInput’s, which reads the history' },
  'src/teacher-handover/teacher-handover.undo.ts': { basis: 'WRITES', why: 'puts a post back where it is still what the handover made of its history row, and removes the row in the same transaction' },
  'src/staffing/staffing-load.service.ts': { basis: 'CURRENT', why: 'one post asked who could take it: the teachers it wants from now on' },
  'src/staffing/unstaffed-requirements.ts': { basis: 'CURRENT', why: 'the posts that want a teacher now' },
  'src/staffing/last-year-teachers.ts': { basis: 'CURRENT', why: 'who had the class at the end of last year, which is the successor after a handover' },
  'src/staffing/engine-release.service.ts': { basis: 'NONE', why: 'releases a post to the motor’s choice by its id' },
  'src/optimization/staffing-proposal.service.ts': { basis: 'WRITES', why: 'locks and writes the teachers it proposes; what it plans on is readLoadInput’s split posts' },
  'src/optimization/schedule-candidates.service.ts': { basis: 'CURRENT', why: 'names the lessons a candidate would lay, which are laid with today’s teachers' },
  'src/cover/cover-suggestions.service.ts': { basis: 'CURRENT', why: 'the class’s teachers are ranked first as vikarie: the ones who have the class now. For a day before a handover’s date that is the successor, not who has the class then; it only orders the list' },
  'src/cover/supervision-cover.service.ts': { basis: 'CURRENT', why: 'who teaches in the area’s years now, for the rastvakt’s cover' },
  'src/calendar/calendar-lessons.service.ts': { basis: 'CURRENT', why: 'the substitute picker offers the subject’s teachers of today, the class’s own first' },
  'src/school-export/lists.ts': { basis: 'CURRENT', why: 'hela skolans data exports the post as it is: the successor' },
  'src/schedule-exchange/exchange.service.ts': { basis: 'CURRENT', why: 'a timetable file names a post’s teacher as it is; an import writes posts into a year of its own' },
  'src/year-rollover/rollover-source.ts': { basis: 'CURRENT', why: 'the carry takes the post’s teacher at the year’s end' },
  'src/year-rollover/rollover-apply.ts': { basis: 'WRITES', why: 'writes the carried posts; no history is carried into a new year' },

  'src/import/import.service.ts': { basis: 'WRITES', why: 'the timplan file writes posts' },
  'src/import/requirement-writes.ts': { basis: 'WRITES', why: 'the batch’s createMany, update and row locks' },
  'src/resources/teaching-requirements.service.ts': { basis: 'WRITES', why: 'the post by hand' },
  'src/resources/requirement-shares.ts': { basis: 'WRITES', why: 'the post’s row lock and shares' },
  'src/resources/teaching-blocks.service.ts': { basis: 'WRITES', why: 'a block’s members' },
  'src/resources/term-halves.service.ts': { basis: 'WRITES', why: 'splits a post into term halves; the history goes on to the halves that keep the post’s teacher (handover-history.carry.ts)' },
  'src/timplan/timplan-requirements.service.ts': { basis: 'WRITES', why: 'fills the year’s posts from the timplan' },

  'src/timplan/timplan-coverage.service.ts': { basis: 'NONE', why: 'minutes per class and subject against the timplan' },
  'src/users/pupil-gaps.read.ts': { basis: 'NONE', why: 'which block and subject each teaching group has posts in' },
  'src/publication/publication-gates.reader.ts': { basis: 'NONE', why: 'lesson counts per week, blocks and buffers' },
  'src/board-fill/board-fill.service.ts': { basis: 'NONE', why: 'a count and newest change of the year’s posts, in the fill’s basis' },
  'src/board-fill/fill-release.service.ts': { basis: 'NONE', why: 'the posts’ weeks, for which lessons run them only together' },
  'src/board-fill/read-block-cards.ts': { basis: 'NONE', why: 'a block’s members and whether each is shared' },
  'src/calendar/block-card-split.service.ts': { basis: 'NONE', why: 'which block a lesson’s post is in' },
  'src/calendar/block-lessons.ts': { basis: 'NONE', why: 'which block a lesson’s post is in' },
  'src/calendar/mass-edit.service.ts': { basis: 'NONE', why: 'which block a lesson’s post is in' },
  'src/calendar/hold-lesson-rows.ts': { basis: 'NONE', why: 'the lessons of the linked blocks, held before a card move' },
  'src/calendar/lunch-break-reads.ts': { basis: 'NONE', why: 'the posts’ dates, to know where the year changes' },
  'src/common/lunch-year-reads.ts': { basis: 'NONE', why: 'the förläggningar’s times and weeks' },
  'src/common/placement-locks.ts': { basis: 'NONE', why: 'counts the posts that have a förläggning, to know whether the rows are read at all' },
  'src/intake/intake.service.ts': { basis: 'NONE', why: 'counts of posts, and of those with no teacher now' },
  'src/intake/prepared-year.ts': { basis: 'NONE', why: 'which classes the following year’s posts reach; no teacher is read' },
  'src/resources/academic-years.service.ts': { basis: 'NONE', why: 'posts a new year bound would strand, by their dates' },
  'src/resources/rooms.service.ts': { basis: 'NONE', why: 'the names on a room’s förläggningar' },
  'src/swaps/swap-snapshot.ts': { basis: 'NONE', why: 'the posts’ blocks and weeks; the lessons are moved as they are, with their own teachers' },
};

/**
 * A read or write of the posts or their shares: a delegate, raw SQL naming either table, or a relation selected, filtered or taken whole (by `true`, or by a
 * constant that holds the select) under any of the names the schema has for them.
 */
const READS_POSTS = new RegExp(
  [
    String.raw`teachingRequirement(Share)?\.(find[A-Za-z]*|groupBy|count|aggregate|create[A-Za-z]*|update[A-Za-z]*|upsert|delete[A-Za-z]*)\b`,
    String.raw`(FROM|JOIN|UPDATE|INTO)\s+"TeachingRequirements"`,
    String.raw`"TeachingRequirementShares"`,
    String.raw`\b(requirements?|teachingRequirements|coTeachingRequirements|requirementShares|teachingRequirementShares):\s*(true\b|[A-Z][A-Z0-9_]{2,}\b|\{\s*(select|include|where|some|none|every)\b)`,
  ].join('|'),
);

/** Counting lessons against posts: whoever calls one of these hands it the lessons, and must hand them as they count today. */
const COUNTS = /\b(coveringGroups|coveringLessons|coveringLocksOf|demandLeftOf|judgeDemandOf|chooseHeldLessons|shareBreaches|boardPostOf)\(/;

const COUNTERS: Record<string, string> = {
  'src/optimization/locked-coverage.ts': 'the rule itself',
  'src/calendar/share-warnings.ts': 'the rule itself, over the lessons master-lessons gives it',
  'src/optimization/post-demand.ts': 'the rule itself, over the locks it is given',
  'src/optimization/held-lessons.ts': 'takes the lessons as they count today from the proxy’s chooseHeld',
  'src/requirement-placements/placement-board.ts': 'the board’s count over the lessons it is given',
  'src/optimization/optimization-proxy.service.ts': 'reads the history (DATED above)',
  'src/requirement-placements/requirement-placements.service.ts': 'reads the history (DATED above)',
  'src/board-tray/board-tray.service.ts': 'reads the history (DATED above)',
  'src/calendar/master-lessons.service.ts': 'reads the history (DATED above)',
  'src/requirement-placements/block-placement-judge.ts': 'takes the members’ locks from its caller',
  'src/requirement-placements/block-placements.service.ts': 'takes the members’ kept lessons from requirement-placements’ keptOf, which reads the history',
  'src/publication/publication-gates.reader.ts': 'counts lessons a week; which half pairs with which does not change the count',
  'src/board-fill/fill-release-kept.ts': 'finds the lessons that run their weeks only together; a half before a date and the one after are found whatever their teachers',
};

/** Comments blanked, so that a file that only names a table in prose is not a reader of it. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\/|(?<![:\\])\/\/.*$/gm, '');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__fixtures__' ? [] : sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = new Map(sources(SRC).map((path) => [relative(ROOT, path), code(readFileSync(path, 'utf8'))] as const));
const matching = (pattern: RegExp): string[] => [...files].filter(([, text]) => pattern.test(text)).map(([path]) => path).sort();
const of = (basis: Basis): string[] => Object.keys(POSTS).filter((path) => POSTS[path]!.basis === basis);

describe('who reads a post’s teacher', () => {
  it('classifies every file that reads or writes the posts, and no file that does not', () => {
    expect(matching(READS_POSTS)).toEqual(Object.keys(POSTS).sort());
  });

  it.each(of('DATED'))('%s reads the history', (path) => {
    expect(files.get(path)).toMatch(/readHandover(History|Entries)\(/);
  });

  it.each(of('DATED'))('%s has a proof that a row changes its answer', (path) => {
    expect(readFileSync(join(ROOT, POSTS[path]!.proof!), 'utf8')).toMatch(/teacherHandoverPost/);
  });

  it.each(of('HANDS_ON'))('%s selects the history’s count with the posts', (path) => {
    expect(files.get(path)).toMatch(/handoverPosts: true/);
  });

  it('classifies every file that counts lessons against posts', () => {
    expect(matching(COUNTS)).toEqual(Object.keys(COUNTERS).sort());
  });
});
