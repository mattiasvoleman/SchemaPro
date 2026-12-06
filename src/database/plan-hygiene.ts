import type { PrismaClient } from '@prisma/client';

/*
 * DE SPARADE PLANERNA (E9, L-1, "H-main"). A foreign key's checks and cascades are SQL statements that Postgres keeps as plans, one set for each connection (ri_triggers.c:
 * an SPI plan the first time a key is checked or acted on in the connection, a generic one after five of its own, kept until the table's relation cache is invalidated:
 * an ANALYZE or a VACUUM of it, DDL). In the state of a database before a school has written its first year, `relpages 0, reltuples 0`, the planner takes the table for
 * what it is NOW (the pages the file has) with a tuple density from the width of a row, and for a table of one page a sequential scan is cheaper than an index lookup (about
 * 2 against 8). A connection that has checked or removed six or more lessons while the tables were a page or two (a hand-made lesson with a teacher, an onboarding, a test,
 * a restore) therefore keeps a SEQUENTIAL scan for each key, and uses it when the whole year is written or removed: every one of the 26 000 checks reads the 26 000 rows.
 * Measured (g573, scripts/test/probe-sparade-planer.ts): 4 classes, a warm connection, the first publication reads CalendarLessons sequentially 9.6 million tuples (2 200 for
 * each row written); 12 classes' write 8.2 s against 2.3 s, and the removal of 5 000 lessons 18.5 s against 5.3 s; 60 classes more than 120 s. The pool keeps an idle connection
 * for 300 s, so it happens. Autovacuum removes the state after the commit (its ANALYZE invalidates the plans in every connection), so it is the FIRST big transaction that
 * meets it. Indexes are not what is missing (#573's are not used in this state) and `enable_bitmapscan = off` does not help against a kept sequential plan.
 *
 * The answer: say so, in the transaction, right before the first big statement, at the moment the table is as big as it is going to be for the checks that follow.
 *  - A removal (a DELETE with keys that cascade or are set to null): before the DELETE.
 *  - A write of rows that other rows hang on (the lessons, then their teachers, groups and pupils): after the parents and before the children, whose checks are what the plans
 *    are for. A plan built BEFORE the parents are written is built against a table of a page, and is the very plan this exists to throw away: it would be kept as one.
 */

/*
 * STATISTIKEN I TRANSAKTIONEN (E9, g580 M-1; migration 20270322090000, DEPLOYMENT.md §49). Renewing a plan makes Postgres plan it again against what it KNOWS of the table
 * (`pg_class.relpages` and `reltuples`), and that is wrong in more states than the never analysed one: a table analysed while it was empty or nearly so (1 page, 0 rows; a few
 * rows over many pages), or one whose statistics another session wrote in the middle of the school's own transaction. The new plan is then the same sequential or whole-index
 * read as the old one. Only ANALYZE says what the table holds now, inside the transaction, and the API's role may not run it: two SECURITY DEFINER functions do, with fixed
 * tables, one for the parents (the lessons and their templates) and one for the eight tables that hang on a lesson.
 *
 *  - A write of new lessons: the PARENTS, after they are written and before their children. Not before: the new rows are what the children's checks look for. Not the children
 *    there: they are still without the new rows, and would be left analysed as that.
 *  - A big statement over lessons that exist (a removal, an avbokning, the rows of moved lessons): BOTH, before it: the cascades read the children, and the keys also go up.
 *
 * ANALYZE takes SHARE UPDATE EXCLUSIVE on each table and holds it to the transaction's end: reads and writes go on, but a second transaction that analyses waits. A function waits at
 * most 3 s for a lock, gives up the rest with a NOTICE and lets the transaction go on with the statistics there are; so it does when it is a deadlock's victim.
 */

/** A write or a removal of this many rows or more is one that the plans matter to: below it, a sequential scan of a table costs less than the replanning. */
export const KEY_PLAN_ROWS = 200;

/** About how many dated rows a lesson has in a year (a weekly lesson over 43 weeks): what a path that replaces or changes N lessons writes or removes. */
export const ROWS_PER_LESSON = 43;

/**
 * What a dated lesson that goes costs a removal's cascades, counted in rows (g629): it cascades into eight tables, and the largest of them, the register, holds some twenty-five rows for
 * each lesson, each looked up by the lesson's key. In a table the planner takes for a page that is a read of the table for each lesson (measured: 199 lessons and a register of 170 000
 * rows read 33 million tuples, and 2.5 s against 0.1 s with the analysis). What a lesson under the threshold costs grows with the school's register, not with the class, so ONE dated
 * lesson is enough to ask for the analysis (the decision of 2026-12-06 on g629 M-1, E9's proposal); a class or a year with no dated lesson takes no lock (g626 L-2).
 */
export const ROWS_PER_DATED_LESSON = KEY_PLAN_ROWS;

/**
 * Throws away the plans this connection has kept (`DISCARD PLANS`, one statement, allowed in a transaction block and by every role), so that the next check or cascade of
 * each key is planned against the tables as they are now. Once for each path that writes or removes thousands of rows, right before the first big statement.
 */
export async function renewKeyPlans(tx: PrismaClient): Promise<void> {
  await tx.$executeRaw`DISCARD PLANS`;
}

/** ANALYZE of CalendarLessons and MasterLessons, in the transaction (app.analyze_lesson_parents, one statement): after a big write of lessons, before what hangs on them is written. */
export async function analyzeLessonParents(tx: PrismaClient): Promise<void> {
  await tx.$executeRaw`SELECT app.analyze_lesson_parents()`;
}

/** ANALYZE of the eight tables that hang on a lesson, in the transaction (app.analyze_lesson_children, one statement): before a big removal. */
export async function analyzeLessonChildren(tx: PrismaClient): Promise<void> {
  await tx.$executeRaw`SELECT app.analyze_lesson_children()`;
}

/**
 * Right before a big statement over lessons that EXIST (a removal, an avbokning's batch rows, the rows of moved lessons): the parents and what hangs on them are analysed, and the plans a
 * connection kept for their keys are thrown away. BOTH, though a removal's cascades read the children: its own keys go up as well (the set null of a template's rows, the batch row's and
 * the LEAD row's check against its lesson), and with the children alone an avbokning and a restore read CalendarLessons through for each row, as before (measured).
 */
export async function renewKeyPlansForRemoval(tx: PrismaClient): Promise<void> {
  await analyzeLessonParents(tx);
  await analyzeLessonChildren(tx);
  await renewKeyPlans(tx);
}

/**
 * A year or classes removed: the plans a connection kept are thrown away always (as before the analyses), and the tables are analysed, and their locks taken, only from KEY_PLAN_ROWS
 * `rows` going with the removal (g626 L-2: an empty class took the lock of ten tables to its commit for nothing): `lessonRowsOf` counts them.
 */
export async function renewKeyPlansForCascade(tx: PrismaClient, rows: number): Promise<void> {
  if (rows >= KEY_PLAN_ROWS) await renewKeyPlansForRemoval(tx);
  else await renewKeyPlans(tx);
}

/**
 * What the removal of these groups takes of lessons, as renewKeyPlansForCascade counts it: each dated lesson as ROWS_PER_DATED_LESSON, and each TEMPLATE as ROWS_PER_LESSON (a removed
 * template is looked up against the dated lessons, so a year that was never published is not a year with nothing to remove). Counted up to KEY_PLAN_ROWS, and by the groups' ids, which both
 * tables are indexed by: through the relation the answer "none" was a read of the school's whole calendar.
 */
export async function lessonRowsOf(tx: PrismaClient, groups: ReadonlyArray<{ id: string }>): Promise<number> {
  const where = { studentGroupId: { in: groups.map((group) => group.id) } };
  const dated = (await tx.calendarLesson.count({ where, take: Math.ceil(KEY_PLAN_ROWS / ROWS_PER_DATED_LESSON) })) * ROWS_PER_DATED_LESSON;
  return dated >= KEY_PLAN_ROWS ? dated : dated + ROWS_PER_LESSON * (await tx.masterLesson.count({ where, take: KEY_PLAN_ROWS }));
}

/**
 * Runs `run` with bitmap scans off, for the big statements whose key checks the planner takes the table for a handful of rows in: the few rows (`reltuples` 5) but many pages
 * state, in which a bitmap scan of the school's rows seems cheaper than an index lookup and reads them all. Pairs with `renewKeyPlans`: the plan is made in the statement.
 * (The key check's plan is kept in the connection, so the setting only needs to hold when it is made.)
 *
 * NO `try`/`finally`: a statement that fails has aborted the transaction, which is the end of the setting too (SET LOCAL), and a restoring statement in a `finally` is refused
 * with 25P02 and replaces the error that matters (a deadlock's, a row security's, a trigger's own): see withoutNestedLoops (calendar/lesson-audience.ts).
 */
export async function withoutBitmapScans<T>(tx: PrismaClient, run: () => Promise<T>): Promise<T> {
  await tx.$executeRaw`SET LOCAL enable_bitmapscan = off`;
  const result = await run();
  await tx.$executeRaw`SET LOCAL enable_bitmapscan = on`;
  return result;
}

/**
 * `renewKeyPlansForRemoval` right before the one big statement (or the few) of a path that removes (or, in an avbokning, writes the batch rows of) `rows` rows with keys to the
 * lessons: nothing for fewer than KEY_PLAN_ROWS. The path says how many rows it is about to write or remove; the statistics and the plans are renewed once, in the transaction, right
 * before.
 *
 * **Not `withoutBitmapScans`, for a removal or a write that cascades (g580).** Where the statistics of a child table are absent (`reltuples -1`, which is what a table
 * has until its first analyze) the cascade into it is planned afresh by the renewal as a bitmap scan of the lesson's own index, and with bitmap scans off the next best plan is a
 * scan of the school's whole index: 16.9 million tuples for the 13 020 lessons of a year at 12 classes with a register on every fifth lesson, against 2 604 with the renewal alone
 * (the same 16.9 million as with no change at all). The cascades are the keys this exists for, so the renewal stands alone here; `writeLessons` turns bitmap scans off itself, for
 * the INSERTs of the lessons and their children, which cascade into nothing (docs/DEPLOYMENT.md 47.3).
 */
export async function forBigKeyWrite<T>(tx: PrismaClient, rows: number, run: () => Promise<T>): Promise<T> {
  if (rows < KEY_PLAN_ROWS) return run();
  await renewKeyPlansForRemoval(tx);
  return run();
}

