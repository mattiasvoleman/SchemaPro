import type { DayLesson } from './master-lessons.service';
import { answersPost } from '../common/lesson-posts';
import { ConflictReads } from './conflict-reads';

/*
 * ETT TA IN LÄSER DET SOM ÄR LIKA FÖR ALLA LEKTIONER EN GÅNG (E7a, Väg A, skyddet av Ta ins tid).
 *
 * A Ta in writes a hundred lessons in ONE transaction, each through the hand edit's own write (createIn, updateIn), and the hand edit reads the whole school for the one lesson
 * it judges: the groups and their pupils, the frames and the rules on årskurser, the other schools' holds, the year, the post's rules. With the database 17 ms away every
 * statement is 17 ms, and 39 of them for each lesson is 0.7 s: it was the number that limited a Ta in to 90 lessons. Most of the 39 are the same answer for every lesson of the
 * Ta in: the school does not change while it is laid.
 *
 * WHAT IT IS. A `ConflictReads` (conflict-reads.ts, which an import already uses to answer the clash rule once for a file) that belongs to the transaction of a Ta in, and that
 * the hand edit finds by the transaction (`batchOf(tx)`): a hand edit has no batch and reads as ever, byte for byte (the budget spec and the adapter probe's (z) pin it).
 * Nothing is passed down the call chain; the one place that begins a batch is Ta in's transaction, the one that ends it is that transaction.
 *
 * WHAT IT MAY REMEMBER, and what it may not.
 *   - FACTS that nothing a Ta in writes can change: the groups, their halves and replacing groups and their pupils, the frames (read for every weekday at once), the weekday's meals and
 *     rules on årskurser, the weekly closures of teachers, rooms and classes by weekday, the pupil buffers and the closed weeks, the shared rooms' seats, the other schools' holds, the year's
 *     flags and rosters, the posts of the year and a post's rules, the teachers with a limit on the post, the work rules with a daily cap, the walks between sites, a subject's name, and
 *     what laying a room asks of the year, the room, the subject and the groups (lay-room.ts). They are read the first time a lesson needs them and kept: a colleague who changes one of them
 *     while the Ta in runs is seen by the lessons that read it after the change, which is a moment the hand edit road has too (the oracle tries the moments) for ONE changed fact; two facts a colleague changes in turn, that the Ta in reads for the first time at different lessons, can be seen as of two moments at once (the room of an earlier lesson as it was, the closure of a later lesson's teacher as it is), an answer no single moment gives; and by the next Ta in in full.
 *   - THE YEAR'S LESSONS, which the Ta in itself changes: read once, and then kept as they are with the Ta in's own writes put in, taken out or moved (`wrote`), so that the next
 *     lesson is judged against the lessons it is judged against today, the ones the Ta in wrote included, and so are the week of its post and the week of its teachers. Nobody else writes lessons of the year
 *     meanwhile: the Ta in holds the year's lock exclusively (lockYearForRegeneration), and a hand edit waits for it (409 SCHEDULE_BUSY after 5 s).
 *   - NOT what the lessons the Ta in writes change: the weekday's lunch locks and the meal count they give are read for every lesson as before (lunch-break-reads.ts), as is the
 *     läslogg row a post warning writes.
 *
 * HELD TO THE HAND EDIT BY A PROOF, not by this comment: scripts/test/probe-ta-in-orakel.ts lays the same Ta in with and without a batch in hundreds of random schools, with
 * refusals made on purpose (a later lesson that the earlier ones of the same Ta in make impossible), and compares what is written and what is refused.
 */

const BATCHES = new WeakMap<object, WriteBatch>();

/** A lesson of the year as the batch keeps it: the day's lessons as the clash rule reads them, with the day they stand on, and whether it stands for a förläggning (week-placements.ts). */
export type StoredLesson = DayLesson & { dayOfWeek: number; fromPlacement?: boolean; isGenerated?: boolean };

export class WriteBatch extends ConflictReads {
  /** The year's lock is held EXCLUSIVE by this transaction (Ta in): the hand edit's share of it (lock_years_for_grundschema_edit) is a statement that waits for nothing. */
  exclusive = false;
  /** The year's lessons that occupy something (a parked lesson occupies nothing), as read once and as the Ta in has changed them since; by year. */
  private readonly years = new Map<string, Promise<StoredLesson[]>>();

  /**
   * The year's lessons, read once (`load` is the statement that reads them) and kept as the Ta in changes them. Every read of a day's lessons, of a post's week or of a teacher's
   * week that the hand edit's write makes is answered from this.
   */
  lessonsOfYear(academicYearId: string, load: () => Promise<StoredLesson[]>): Promise<StoredLesson[]> {
    let answer = this.years.get(academicYearId);
    if (!answer) {
      answer = load();
      this.years.set(academicYearId, answer);
      answer.catch(() => this.years.delete(academicYearId));
    }
    return answer;
  }

  /**
   * The day's lessons less the excluded ids, for the clash rule: from the year as it was read once and as the Ta in has changed it since. `loadYear` reads the year's lessons;
   * a caller that has no such read (the base class's) is answered as the base class answers.
   */
  override async dayLessons<T>(academicYearId: string, dayOfWeek: number, excludeIds: readonly string[], load: () => Promise<T>, loadYear?: () => Promise<T>): Promise<T> {
    if (!loadYear) return super.dayLessons(academicYearId, dayOfWeek, excludeIds, load);
    const out = new Set(excludeIds);
    const year = await this.lessonsOfYear(academicYearId, loadYear as unknown as () => Promise<StoredLesson[]>);
    return year.filter((lesson) => lesson.dayOfWeek === dayOfWeek && !out.has(lesson.id)) as unknown as T;
  }

  /** The lessons of a post (a subject as a class sits it, lesson-posts.ts) as they stand, a parked lesson left out: what the distribution and the shares of a lesson are counted over. */
  async postWeek(academicYearId: string, studentGroupId: string, subjectId: string, loadYear: () => Promise<StoredLesson[]>): Promise<StoredLesson[]> {
    return (await this.lessonsOfYear(academicYearId, loadYear)).filter((lesson) => answersPost(lesson, { studentGroupId, subjectId }));
  }

  /** The lessons the teachers lead or are medlärare on, a parked lesson left out: what a teacher's day is counted over. */
  async teachersWeek(academicYearId: string, teacherIds: readonly string[], loadYear: () => Promise<StoredLesson[]>): Promise<StoredLesson[]> {
    const wanted = new Set(teacherIds);
    return (await this.lessonsOfYear(academicYearId, loadYear)).filter((lesson) => (lesson.teacherId !== null && wanted.has(lesson.teacherId)) || (lesson.coTeacherId !== null && wanted.has(lesson.coTeacherId)));
  }

  /**
   * A lesson as the Ta in has written it (made, moved, laid back from the tray, parked): the year's lessons that are read afterwards have it as it is now, or do not have it when it
   * occupies nothing. A year not read yet is not touched: the database has the lesson already when it is read.
   */
  async wrote(academicYearId: string, lesson: StoredLesson & { isParked: boolean }): Promise<void> {
    const year = this.years.get(academicYearId);
    if (!year) return;
    const lessons = await year;
    const at = lessons.findIndex((entry) => entry.id === lesson.id);
    const { isParked, ...kept } = lesson;
    if (isParked) {
      if (at >= 0) lessons.splice(at, 1);
      return;
    }
    if (at >= 0) lessons[at] = kept;
    else lessons.push(kept);
  }
}

/** Begins the batch of a transaction: Ta in's, and nobody else's. */
export function beginBatch(tx: object, options: { exclusive: boolean }): WriteBatch {
  const batch = new WriteBatch();
  batch.exclusive = options.exclusive;
  BATCHES.set(tx, batch);
  return batch;
}

/** The transaction's batch, or null for the hand edit that has none. */
export function batchOf(tx: object): WriteBatch | null {
  return BATCHES.get(tx) ?? null;
}

/** Ends it: the transaction is over, and nothing is kept. */
export function endBatch(tx: object): void {
  BATCHES.delete(tx);
}
