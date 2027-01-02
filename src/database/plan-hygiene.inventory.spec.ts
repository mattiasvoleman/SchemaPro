import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * EVERY PATH THAT WRITES OR REMOVES THOUSANDS OF ROWS WITH KEYS TO THE LESSONS SAYS WHAT IT DOES ABOUT THE PLANS A CONNECTION KEPT (E9, L-1, "H-main").
 *
 * The plans of a foreign key's checks and cascades are kept per connection, and a connection that has met the keys while the tables were a page or two keeps a plan that reads
 * the whole table for each check (plan-hygiene.ts, DEPLOYMENT.md §47). The paths that write or remove thousands of rows throw them away right before the first big statement;
 * this keeps the list of those paths, so that a path that is added or taken away is named here with the reason.
 *
 * It reads src/ (not the specs) and fails on
 *
 *  1. a file that imports plan-hygiene.ts that is not in USERS, or a file of USERS that does not;
 *  2. the keyword DISCARD anywhere but in plan-hygiene.ts: the paths ask for it by the helpers (which hold the order and the threshold and are tested), not in SQL of their own;
 *  3. a file that writes or removes lesson rows by the set (a `createMany`, a `deleteMany`, an INSERT or a DELETE on the lessons' tables, or a delete of a class or a year) that is in
 *     neither USERS nor DO_NOT_ASK. A new writer is named here, with the reason, when it is written (g580: the list above only said who asks, so a path that should ask and did not
 *     was in no list at all).
 *
 * The paths that DO NOT renew, with the reason, are in DEPLOYMENT.md §47.2: one lesson changed, a pupil's move, a vikarie's decision, a register (a statement has a few checks).
 */

const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src');

/** The files that ask for the plans to be made again, and for which path. */
const USERS: Record<string, string> = {
  'src/calendar/materialise-writes.ts': 'the first publication, a refill and the new lessons of a publication: the lessons, then what hangs on them',
  'src/publication/draft-discard.ts': "a discarded draft: the parents analysed and the plans renewed before the draft's own lessons go, and the plans again before the rows of the deleted lessons are relinked",
  'src/publication/draft-publish.ts': 'the publication of a draft: the rows taken',
  'src/optimization/optimization-proxy.service.ts': "Generera's write: the two removals",
  'src/calendar/schedule-versions.service.ts': 'a version restored: the replaced lessons and their rows',
  'src/calendar/tray-rows.ts': 'many lessons laid back on the tray by a restore: the rows they may not keep, counted first',
  'src/calendar/mass-edit.service.ts': 'a mass change and a mass removal: both analyses and the plans, once before each loop',
  'src/resources/academic-years.service.ts': 'a year removed: the plans, and the analyses when enough goes with it',
  'src/resources/student-groups.service.ts': 'a class removed, one or many: the same',
  'src/publication/cancellation-core.ts': "a bulk avbokning's batch rows",
  'src/publication/activity-replacements.ts': "a schedule activity's replacement lessons",
};

/**
 * What a writer of lesson rows by the set is found by: the rows it writes or removes are checked against their lesson by key (the children's keys) or cascade by key (what the
 * lesson's removal takes with it). A file that matches one of these and is not in USERS must be in DO_NOT_ASK.
 */
const WRITES: RegExp[] = [
  /\b(?:calendarLesson|masterLesson)\.(?:createMany|deleteMany|delete|create|updateMany)\b/,
  /\b(?:calendarLessonTeacher|calendarLessonGroup|calendarLessonStudent|cancellationBatchLesson|publicationPendingRemoval|scheduleActivityLesson|attendanceRecord|lessonLog|lessonSubstituteNote)\.(?:createMany|deleteMany|create|upsert)\b/,
  /\b(?:studentGroup|academicYear|subject|room|user|school)\.(?:delete|deleteMany)\b/,
  /INSERT\s+INTO\s+"(?:CalendarLessons|CalendarLessonTeachers|CalendarLessonGroups|CalendarLessonStudents|CancellationBatchLessons|ScheduleActivityLessons|PublicationPendingRemovals|AttendanceRecords|LessonLogs|MasterLessons)"/,
  /DELETE\s+FROM\s+"(?:CalendarLessons|MasterLessons|CalendarLessonTeachers|CalendarLessonGroups|CalendarLessonStudents|AttendanceRecords|StudentGroups|AcademicYears)"/,
  /UPDATE\s+"CalendarLessons"/,
];

/**
 * The writers that do not ask, and why (DEPLOYMENT.md §47.2). "Follow-up" names a path that can write or remove thousands of rows and that nobody has asked to renew yet: it is a
 * decision, not a reason.
 */
const DO_NOT_ASK: Record<string, string> = {
  'src/attendance/attendance.service.ts': "a register: the rows of one lesson (its class), each checked against the lesson once: some dozens",
  'src/board-fill/fill-release.service.ts': 'updates only: two flags (isLocked, isGenerated), and no key to a lesson is written',
  'src/calendar/block-card-split.service.ts': "a block's card cut or put together again (E6-5): updates of the lessons here, and the rows are moved as one lesson's cut and one card's move move them, at most BLOCK_SPLIT_CAP lessons",
  'src/calendar/calendar-lessons.service.ts': "one lesson's teacher: one row",
  'src/calendar/extra-lesson.service.ts': 'an extra lesson on one date, added or taken away: one lesson and its teachers',
  'src/calendar/lesson-audience.ts': "a lesson's extra classes and named pupils: some dozens of rows for one lesson; the mass change renews once for many",
  'src/calendar/lesson-split.service.ts': "one lesson cut or put together again: its forty dated rows are given another lesson by one statement (Dela lektion). A handover's step cuts a card's lessons at once, some hundreds or a thousand rows by one statement, each checked against its new lesson (follow-up: the renewal right before it)",
  'src/calendar/lesson-teacher-rows.ts': "the rows' teachers: a hand edit's are one lesson's, some dozens (the mass change renews once for many); a publication's are written once for all the lessons it moves, and can be thousands (follow-up: the renewal right before them)",
  'src/calendar/master-lessons.service.ts': "one lesson, a hand edit or a delete: its forty dated rows, each cascading by key; the mass change renews once for many",
  'src/calendar/propagate-template.ts': "one lesson's stale rows: some dozens; the mass change renews once for many",
  'src/calendar/restore-calendar.ts': "sweepReplacedRows and moveRows: called by ScheduleVersionsService.replaceCarryingCalendar, which renews before them",
  'src/calendar/restore-halves.ts': "the halves a restore puts together, before the pairing: the later halves' rows are given to the first by one statement for all the chains, planned without nested loops (withoutNestedLoops) as the publication's band does it (g661)",
  'src/publication/split-band.ts': "the publication of a draft: the rows of the weeks of the halves a lesson was cut into are given to them by one statement, as a cut does it in Direkt (lesson-split.service.ts): the dozens of rows of each cut",
  'src/cover/cover.service.ts': "a vikarie's decision: a bulk is at most 200 lessons, one LEAD row each",
  'src/cover/board-store.ts': "the board's bulk decisions: at most 200 lessons, each updated once and at most one teacher row taken off each",
  'src/cover/day-apply-store.ts': "a day's apply: at most 200 lessons, one teacher row taken off and one put in for each",
  'src/cover/undo-store.ts': "the board's bulk Ångra: at most 200 lessons, and on each the few teacher rows one decision put on or took off",
  'src/exams/exam-planner.service.ts': 'updates only: no key to a lesson is written',
  'src/lesson-log/lesson-log.service.ts': 'one row',
  'src/optimization/room-optimization.service.ts': 'updates only: no key to a lesson is written',
  'src/publication/draft.service.ts': "the switch to Direkt lets go of the recorded rows that have begun: nothing hangs on a record, so nothing cascades (Kasta utkast writes in draft-discard.ts)",
  'src/publication/held-passes.ts': 'updates only: the lesson teachers a pass keeps (a jsonb value), and no key to a lesson is written; the teacher rows of a release are lesson-teacher-rows.ts',
  'src/publication/schedule-activities.service.ts': "an activity removed or changed: its replacement lessons, and the rows whose template has moved, go by one DELETE each, which cascades by key (follow-up: the renewal right before them; reversePlan only reads)",
  'src/requirement-placements/placement-write-in.service.ts': "a förläggning's write-in removes the lessons it replaces with their dated rows, forty a lesson (follow-up: the same two removals as Generera's)",
  'src/resources/rooms.service.ts': 'one room: its rows are let go of by one statement for each key',
  'src/resources/school-break-closing.ts': "a break takes the dated rows of the days it newly closes with their children by key, thousands in a large school (follow-up)",
  'src/resources/subjects.service.ts': 'one subject: one statement for each key',
  'src/schedule-exchange/exchange.service.ts': 'writes lessons (templates) whose keys are to classes, subjects and people, not to a dated lesson',
  'src/swaps/swaps.service.ts': 'updates only: no key to a lesson is written',
  'src/teacher-handover/teacher-handover.placements.ts': "a handover's step: the two flags of the lessons the step cut, and the förläggningar they were written from: a few rows",
  'src/teacher-handover/teacher-handover.step.ts': "a handover's step: one flag (isGenerated) of the lessons of one group; no key to a lesson is written",
  'src/teacher-handover/teacher-handover.undo.ts': "a handover's step back: the same flag given back, to one group's lessons; no key to a lesson is written",
  'src/teacher-handover/teacher-handover.run.ts': "a handover's step: the teacher rows of one group's dated lessons (one post's year, a block card's posts together), two statements by the set: some hundreds of rows (follow-up if a step grows: the renewal right before them)",
  'src/users/users.service.ts': "a person removed: one cascade statement for each key of the person, read once each (a bulk removal is at most some hundreds of persons)",
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '__fixtures__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(?:spec|e2e-spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}
const files = sources(SRC).map((path) => ({ file: relative(ROOT, path), text: readFileSync(path, 'utf8') }));

describe('the plans of the keys: who asks for them to be made again', () => {
  it('the files that import plan-hygiene are the ones this list names', () => {
    // A static import, and the two ways round it (a dynamic import and a require): a file that takes the helpers by one of them is as much a user.
    const importing = files.filter(({ file, text }) => file !== 'src/database/plan-hygiene.ts' && /from '(?:\.\.?\/)+(?:database\/)?plan-hygiene'|(?:import|require)\(\s*['"][^'"]*plan-hygiene['"]/.test(text)).map(({ file }) => file);
    expect(importing.sort()).toEqual(Object.keys(USERS).sort());
  });

  it('DISCARD PLANS is sent by plan-hygiene.ts and nowhere else', () => {
    // The keyword DISCARD in any file but the helper's, however the statement is put together ('DISCARD ' + 'PLANS', a template): the SQL is upper case, the prose is not.
    expect(files.filter(({ text }) => /\bDISCARD\b/.test(text)).map(({ file }) => file)).toEqual(['src/database/plan-hygiene.ts']);
  });

  it('says for each file which of the helpers it asks for, and how many times: both analyses before a removal, the parents after the lessons are written, or the plans alone', () => {
    // A removal that asked for the plans alone would plan its cascades and checks against what the tables were, not what they hold (g580 M-1), and nothing else here would say so.
    const calls = (name: string) =>
      Object.fromEntries(
        files
          .filter(({ file }) => file !== 'src/database/plan-hygiene.ts')
          .map(({ file, text }) => [file, text.match(new RegExp(`\\b${name}\\(`, 'g'))?.length ?? 0] as const)
          .filter(([, count]) => count > 0)
          .sort(([a], [b]) => a.localeCompare(b)),
      );
    expect({ ...calls('forBigKeyWrite') }).toEqual({
      'src/calendar/schedule-versions.service.ts': 1,
      'src/calendar/tray-rows.ts': 1,
      'src/optimization/optimization-proxy.service.ts': 1,
      'src/publication/cancellation-core.ts': 1,
      'src/publication/draft-publish.ts': 1,
    });
    expect(calls('renewKeyPlansForRemoval')).toEqual({
      'src/calendar/mass-edit.service.ts': 2,
      'src/calendar/schedule-versions.service.ts': 1,
      'src/publication/activity-replacements.ts': 1,
    });
    // A year or classes removed: the analyses only when enough goes with them, the plans always (one for a year; one and many classes).
    expect(calls('renewKeyPlansForCascade')).toEqual({ 'src/resources/academic-years.service.ts': 1, 'src/resources/student-groups.service.ts': 2 });
    // A restore reads the rows joined with their lessons before it writes anything: the parents are analysed for that read.
    expect(calls('analyzeLessonParents')).toEqual({ 'src/calendar/materialise-writes.ts': 1, 'src/calendar/schedule-versions.service.ts': 1, 'src/publication/draft-discard.ts': 1 });
    // The plans alone: where the lessons are written (before the parents, and before their children) and a discarded draft, which analyse the parents themselves.
    expect(calls('renewKeyPlans')).toEqual({
      'src/calendar/materialise-writes.ts': 2,
      'src/publication/draft-discard.ts': 2,
    });
  });

  it('the two analyses are called by plan-hygiene.ts and nowhere else: the paths ask by the helpers', () => {
    expect(files.filter(({ text }) => /analyze_lesson_(?:parents|children)/.test(text)).map(({ file }) => file)).toEqual(['src/database/plan-hygiene.ts']);
  });

  it('every file that writes or removes lesson rows by the set either asks for the plans or says in DO_NOT_ASK why it does not', () => {
    const writers = files.filter(({ file, text }) => file !== 'src/database/plan-hygiene.ts' && WRITES.some((write) => write.test(text))).map(({ file }) => file);
    const unnamed = writers.filter((file) => !(file in USERS) && !(file in DO_NOT_ASK));
    expect(unnamed).toEqual([]);
  });

  it('DO_NOT_ASK names only files that still write, and none that ask', () => {
    const writes = new Set(files.filter(({ text }) => WRITES.some((write) => write.test(text))).map(({ file }) => file));
    expect(Object.keys(DO_NOT_ASK).filter((file) => !writes.has(file))).toEqual([]);
    expect(Object.keys(DO_NOT_ASK).filter((file) => file in USERS)).toEqual([]);
  });
});
