import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

/**
 * A lesson counts in the post of every class that sits it: its own and each extra class (samläsning, lesson-posts.ts). A reader that joins a lesson to a post by the
 * lesson's own class alone leaves a samläst lesson out of the other classes' posts, and nothing falls until a school reads two classes together. So every such join is
 * listed here with why the own class is what is asked. A new one is either written with classesOf, lessonsByPost or answersPost (lesson-posts.ts), or added with its
 * reason. What is matched: a key or a comparison made of a lesson's studentGroupId and subjectId (either first, === or !==, broken over lines or not), and a read of
 * MasterLessons filtered by both.
 *
 * WHAT IS MISSED, so a new reader is still looked at: a lesson held in a variable of another name than those in LESSON (row, entry, item); a calendar lesson's own class
 * (calendarLesson); raw SQL; a comparison made inside a helper; a key or comparison spread over more than the two sides, and a `where` with a nested object between the two.
 */

const ROOT = join(__dirname, '..', '..');

const OWN_CLASS_ONLY: Record<string, { joins: number; because: string }> = {
  'src/board-fill/read-block-cards.ts': { joins: 1, because: 'the lessons the next Generera replaces: a lesson with an extra class is kept, so it is never one of them' },
  'src/board-tray/board-tray.service.ts': { joins: 3, because: 'a förläggning writes a lesson for its own post’s class, and the tray offers a parked lesson, or the parked halves of one, back to the post it was parked from; what answers a post is read by postKey above' },
  'src/calendar/block-card-split.service.ts': { joins: 2, because: 'a block card is made of the lessons of the block’s own posts' },
  'src/calendar/block-lessons.ts': { joins: 1, because: 'whether a lesson can be a member of a block: by its own post' },
  'src/calendar/master-lessons.service.ts': { joins: 3, because: 'block cards (the lesson’s own post), and postOf’s key, which postsOf asks once for every class that sits the lesson' },
  'src/optimization/candidate-metrics.ts': { joins: 1, because: 'tells one schedule’s lesson from another’s; counts nothing against a post' },
  'src/optimization/optimization-proxy.service.ts': { joins: 1, because: 'where an unlocked lesson of a demand stood last, for the run to stay near it: a lesson read with another class is kept, not laid again' },
  'src/optimization/start-schedule.ts': { joins: 1, because: 'a lesson read with another class never starts a lesson of Lägg ett första schema' },
  'src/publication/pending-rows.ts': { joins: 1, because: 'matches calendar rows to the lesson they were written from; counts nothing against a post' },
  'src/publication/publication-gates.reader.ts': { joins: 2, because: 'PUB_EXTRA_LESSONS is of the post’s own lessons (what samläsning adds is PUB_SHARED_OVER’s), and a block stands by its posts’ own lessons' },
  'src/requirement-placements/placement-write-in.ts': { joins: 2, because: 'the lessons a förläggning wrote, which are of its own post’s class, and whether one of them is already the write planned' },
  'src/swaps/swap-block-lock.ts': { joins: 1, because: 'the block a lesson is a member of: by its own post' },
  'src/swaps/swap-context.ts': { joins: 1, because: 'the block a lesson is a member of: by its own post' },
  'src/teacher-handover/teacher-handover.placements.ts': { joins: 1, because: 'the post a lesson written from a förläggning belongs to: its own' },
  'src/teacher-handover/teacher-handover.service.ts': { joins: 1, because: 'the block a lesson is a member of: by its own post' },
  'web/components/schedule/block-cards.tsx': { joins: 1, because: 'a block card is made of the lessons of the block’s own posts' },
  'web/lib/version-diff.ts': { joins: 1, because: 'tells which lesson in a version a pair of halves was cut from; counts nothing against a post' },
  'web/lib/candidates/moved.ts': { joins: 2, because: 'tells one schedule’s lesson from another’s; counts nothing against a post' },
  'web/lib/half-class-timplan.ts': { joins: 1, because: 'looks a timplanspost up, not a lesson' },
};

const LESSON = '(lesson|master|candidate|kept|held|other|moved|l|m)';
/** Class then subject, and subject then class. */
const ORDERS = [
  ['studentGroupId', 'subjectId'],
  ['subjectId', 'studentGroupId'],
] as const;
/** «The same post» (=== with &&) and «another post» (!== with ||), on one line or broken before or after the operator. */
const COMPARISONS = [
  ['===', '&&'],
  ['!==', '\\|\\|'],
] as const;
const JOINS = [
  new RegExp(`\\$\\{${LESSON}\\??\\.(?:studentGroupId|subjectId)\\}[:|]\\$\\{\\1\\??\\.(?:subjectId|studentGroupId)\\}`, 'g'),
  ...ORDERS.flatMap(([first, second]) =>
    COMPARISONS.flatMap(([equals, and]) => [
      new RegExp(`\\b${LESSON}\\??\\.${first}\\s*${equals}\\s*[\\w.?!]+\\s*${and}\\s*\\1\\??\\.${second}\\s*${equals}`, 'g'),
      new RegExp(`${equals}\\s*${LESSON}\\??\\.${first}\\s*${and}\\s*[\\w.?!]+\\s*${equals}\\s*\\1\\??\\.${second}\\b`, 'g'),
    ]),
  ),
  ...ORDERS.map(([first, second]) => new RegExp(`masterLesson\\.(?:findMany|findFirst|count|groupBy|aggregate)\\(\\{\\s*where: \\{[^{}]*\\b${first}\\b[^{}]*\\b${second}\\b`, 'g')),
];

const joinsIn = (text: string): number => JOINS.reduce((sum, pattern) => sum + [...text.matchAll(pattern)].length, 0);

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return ['node_modules', '.next', '__fixtures__'].includes(entry.name) ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(spec|test)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('a lesson is joined to a post by the own class only where that is what is asked (lesson-posts)', () => {
  it.each([
    ['a key of the lesson’s class and subject', 'byPost.get(`${lesson.studentGroupId}:${lesson.subjectId}`)'],
    ['the same the other way round', 'const place = `${master.subjectId}|${master.studentGroupId}`'],
    ['a filter on both', 'lessons.filter((l) => l.studentGroupId === groupId && l.subjectId === subjectId)'],
    ['a post looked up for a lesson', 'posts.find((post) => post.studentGroupId === lesson.studentGroupId && post.subjectId === lesson.subjectId)'],
    ['a read of the year’s lessons', 'tx.masterLesson.findMany({\n  where: { academicYearId, studentGroupId, subjectId },\n})'],
    ['a read with the subject first', 'tx.masterLesson.count({ where: { subjectId, studentGroupId } })'],
    ['a test for another post', 'if (lesson.studentGroupId !== post.studentGroupId || lesson.subjectId !== post.subjectId) continue'],
    ['a comparison broken over lines', 'lesson.studentGroupId === post.studentGroupId &&\n    lesson.subjectId === post.subjectId'],
    ['the lesson on the right, subject first', 'posts.find((post) => post.subjectId === lesson.subjectId && post.studentGroupId === lesson.studentGroupId)'],
  ])('sees %s', (_, text) => {
    expect(joinsIn(text)).toBe(1);
  });

  it('does not see a comparison that asks the extra classes too', () => {
    expect(joinsIn('(lesson.studentGroupId === groupId || lesson.extraGroupIds.includes(groupId)) && lesson.subjectId === subjectId')).toBe(0);
  });

  it('lists every such join, with its reason', () => {
    const found = Object.fromEntries(
      ['src', 'web/app', 'web/components', 'web/lib']
        .flatMap((directory) => sources(join(ROOT, directory)))
        .flatMap((file) => {
          const joins = joinsIn(readFileSync(file, 'utf8'));
          return joins > 0 ? [[relative(ROOT, file), joins] as const] : [];
        }),
    );
    expect(found).toEqual(Object.fromEntries(Object.entries(OWN_CLASS_ONLY).map(([file, { joins }]) => [file, joins])));
  });
});
