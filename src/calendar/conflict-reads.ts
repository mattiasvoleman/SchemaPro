import type { PrismaClient } from '@prisma/client';
import { readHomePupils, type HomeRow, type RosterBasis } from '../year-rollover/projected-rosters';
import type { AskingRast } from './board-rast-before';

/**
 * What `MasterLessonsService.findConflicts` reads from the database, kept for
 * the rest of a FILE's rows (Schemat som tabell och i öppna format, the review
 * of PR #256, H6).
 *
 * A hand edit asks the clash rule once and the rule reads the school each time:
 * the day's lessons, the pupil buffers, the groups in play and their pupils,
 * the weekly unavailability. An import asks it once per row, five thousand
 * times, with nothing written in between, and the same reads came back nine
 * statements a row: 76 s for a preview of 5 000 rows. Passed as
 * `options.reads`, this answers each read ONCE for the whole file and each
 * later row from memory.
 *
 * NOT A NEW RULE. The rule is not touched and has one body; only where its
 * facts come from differs. Each cached read is answered by the same statement
 * the rule would have sent, or by a union of such statements, one per id, so
 * an answer built from the cache is the answer the database would have given:
 *
 *   - `once` memoises a read by the whole of its arguments (the day's lessons
 *     for a year, a day and a set of excluded ids; the pupil buffers of a year;
 *     the day's weekly constraints for a year);
 *   - groups, class halves, replacing groups and the pupils of a group are read
 *     through per id: a statement `WHERE id IN (…)` is the union of its ids, so
 *     asking for the ids not yet seen and joining them to the ones that were is
 *     the same answer. The home side of the roster is read through the year's
 *     basis (readHomePupils, as every roster reader must: next year's
 *     grundschema, laid in spring, is read on a projected basis), and what the
 *     basis leaves in each class is what is kept: the overlay moves a pupil to
 *     the class it is bound for and takes it out of the one it leaves, class
 *     by class, so the classes read one by one add up to the classes read
 *     together.
 *
 * ONE LIFETIME. An instance belongs to ONE plan, inside ONE transaction that
 * writes nothing the rule reads between its first and its last row. It must
 * never outlive that, and never be shared between requests: it holds the
 * school's lessons, pupils and groups as they were when read.
 */

/** A group as the roster read needs it. */
export interface GroupFacts {
  id: string;
  halfOfId: string | null;
  replacesSubjectId: string | null;
  academicYearId: string;
  kind: 'CLASS' | 'TEACHING_GROUP';
}

const GROUP_SELECT = { id: true, halfOfId: true, replacesSubjectId: true, academicYearId: true, kind: true } as const;

export class ConflictReads {
  private readonly memo = new Map<string, Promise<unknown>>();
  /** id -> the group, or null when the database has no such group. */
  private readonly groups = new Map<string, GroupFacts | null>();
  /** class id -> its halves, for the classes already asked about. */
  private readonly halves = new Map<string, GroupFacts[]>();
  /** `${year}|${subject}` -> the groups of that year replacing that subject. */
  private readonly replacing = new Map<string, GroupFacts[]>();
  /**
   * `${basis}|${group id}` -> the active pupils whose home class it is on that basis. A group's home pupils are what the year's basis leaves in it: a year not yet activated moves pupils
   * out of last year's classes and into its own, so ONE group is another list on another basis. A list of drafts reads more than one year (the clash rule is held against every lesson of
   * the date, whichever year it is in), so the answer is kept per basis and never handed to a reader of another.
   */
  private readonly home = new Map<string, HomeRow[]>();
  private readonly basisIds = new WeakMap<object, number>();
  private basisCount = 0;
  private basisKey(basis: RosterBasis, id: string): string {
    let number = this.basisIds.get(basis);
    if (number === undefined) {
      number = this.basisCount++;
      this.basisIds.set(basis, number);
    }
    return `${number}|${id}`;
  }
  /** group id -> the active pupils who are members of it. */
  private readonly members = new Map<string, Array<{ studentId: string; studentGroupId: string }>>();

  /**
   * The year's placed lessons of one weekday, less the excluded ids: the
   * `sameDay` read of the clash rule, as a method so that a reader which
   * already holds the whole year (the swap search, src/swaps) answers it from
   * memory, in the same shape and without a statement. Memoised by the whole of
   * its arguments here, as every read of a file is.
   */
  dayLessons<T>(
    academicYearId: string,
    dayOfWeek: number,
    excludeIds: readonly string[],
    load: () => Promise<T>,
    /** The day with nothing excluded, for a reader that keeps the day and takes the excluded ids out itself (write-batch.ts); this class does not use it. */
    _loadAll?: () => Promise<T>,
  ): Promise<T> {
    // A day read whole for a list of lessons (the klasslärare's waiting drafts, one statement for all of them): less the ids this ask excludes, which is the statement it would have sent.
    const whole = this.wholeDays.get(`${academicYearId}|${dayOfWeek}`);
    if (whole) {
      const excluded = new Set(excludeIds);
      return whole.then((rows) => rows.filter((row) => !excluded.has((row as { id: string }).id)) as unknown as T);
    }
    return this.once(`sameDay|${academicYearId}|${dayOfWeek}|${[...excludeIds].sort().join(',')}`, load);
  }

  /** `${year}|${weekday}` -> the year's placed lessons of that weekday, none left out (see `readDayWhole`). */
  private readonly wholeDays = new Map<string, Promise<unknown[]>>();

  /**
   * Reads one weekday of a year ONCE, none of its lessons left out, for every later `dayLessons` of that day to take its own exclusions from in memory. The rule asks for the day less
   * the lesson it holds (and less the lessons a block card moves): the same rows with those ids filtered away, which is the same answer. `load` is the rule's own read with no ids
   * excluded; a failed read is not kept.
   */
  readDayWhole(academicYearId: string, dayOfWeek: number, load: () => Promise<unknown[]>): Promise<unknown[]> {
    const key = `${academicYearId}|${dayOfWeek}`;
    let answer = this.wholeDays.get(key);
    if (!answer) {
      answer = load();
      this.wholeDays.set(key, answer);
      answer.catch(() => this.wholeDays.delete(key));
    }
    return answer;
  }

  /** A read answered once for the arguments that make its key. */
  /** What `once` holds under `key`, or undefined when nothing has asked for it: for a reader that would otherwise send the read again, and must send nothing new when nobody has. */
  peek<T>(key: string): Promise<T> | undefined {
    return this.memo.get(key) as Promise<T> | undefined;
  }

  /** A read that is stale once the caller has written: the next `once` of the key reads it again. */
  forget(key: string): void {
    this.memo.delete(key);
  }

  once<T>(key: string, load: () => Promise<T>): Promise<T> {
    let answer = this.memo.get(key) as Promise<T> | undefined;
    if (!answer) {
      answer = load();
      this.memo.set(key, answer);
      // A failed read is not kept: the transaction is dead anyway, but a retry must ask again.
      answer.catch(() => this.memo.delete(key));
    }
    return answer;
  }

  /** The school's rasts, read once: by the judge (day-rules-judge.ts), or handed over by a caller whose snapshot of the board has read them already (the same fields). */
  rastsOfSchool(schoolId: string, load: () => Promise<AskingRast[]>): Promise<AskingRast[]> {
    return this.once(`rasts|${schoolId}`, load);
  }

  /** The groups `rosterOf`'s first statement returns: asked, halves of the asked, and the replacing groups. */
  async groupsInPlay(
    tx: PrismaClient,
    asked: readonly string[],
    replacing: { subjectIds: readonly string[]; academicYearId: string } | null,
  ): Promise<GroupFacts[]> {
    const found = new Map<string, GroupFacts>();

    const unknown = asked.filter((id) => !this.groups.has(id));
    if (unknown.length > 0) {
      const rows = await tx.studentGroup.findMany({ where: { id: { in: unknown } }, select: GROUP_SELECT });
      for (const row of rows) this.groups.set(row.id, row);
      for (const id of unknown) if (!this.groups.has(id)) this.groups.set(id, null);
    }
    for (const id of asked) {
      const group = this.groups.get(id);
      if (group) found.set(group.id, group);
    }

    for (const group of await this.halvesOfClasses(tx, asked)) found.set(group.id, group);

    if (replacing && replacing.subjectIds.length > 0) {
      const missing = replacing.subjectIds.filter((subjectId) => !this.replacing.has(`${replacing.academicYearId}|${subjectId}`));
      if (missing.length > 0) {
        const rows = await tx.studentGroup.findMany({
          where: { replacesSubjectId: { in: [...missing] }, academicYearId: replacing.academicYearId },
          select: GROUP_SELECT,
        });
        for (const subjectId of missing) {
          this.replacing.set(
            `${replacing.academicYearId}|${subjectId}`,
            rows.filter((row) => row.replacesSubjectId === subjectId),
          );
        }
        for (const row of rows) if (!this.groups.has(row.id)) this.groups.set(row.id, row);
      }
      for (const subjectId of replacing.subjectIds) {
        for (const group of this.replacing.get(`${replacing.academicYearId}|${subjectId}`) ?? []) found.set(group.id, group);
      }
    }
    return [...found.values()];
  }

  /** The halves of the given classes (the siblings statement of `rosterOf`, and its first statement's `halfOfId` arm). */
  async halvesOfClasses(tx: PrismaClient, classIds: readonly string[]): Promise<GroupFacts[]> {
    const missing = classIds.filter((id) => !this.halves.has(id));
    if (missing.length > 0) {
      const rows = await tx.studentGroup.findMany({ where: { halfOfId: { in: [...missing] } }, select: GROUP_SELECT });
      for (const id of missing) this.halves.set(id, rows.filter((row) => row.halfOfId === id));
      for (const row of rows) if (!this.groups.has(row.id)) this.groups.set(row.id, row);
    }
    return classIds.flatMap((id) => this.halves.get(id) ?? []);
  }

  /**
   * The pupils of the given groups, both sides of the roster, as `rosterOf`
   * reads them: active STUDENTs whose home class is the group (under the
   * year's basis) and active STUDENTs who are members of it.
   */
  async pupilsOf(
    tx: PrismaClient,
    basis: RosterBasis,
    ids: readonly string[],
  ): Promise<{ home: HomeRow[]; teaching: Array<{ studentId: string; studentGroupId: string }> }> {
    const missingHome = ids.filter((id) => !this.home.has(this.basisKey(basis, id)));
    const missingMembers = ids.filter((id) => !this.members.has(id));
    if (missingHome.length > 0 || missingMembers.length > 0) {
      const [homeRows, memberRows] = await Promise.all([
        missingHome.length > 0 ? readHomePupils(tx, basis, { role: 'STUDENT', isActive: true }, missingHome) : Promise.resolve([] as HomeRow[]),
        missingMembers.length > 0
          ? tx.studentGroupMember.findMany({
              where: { studentGroupId: { in: [...missingMembers] }, student: { role: 'STUDENT', isActive: true } },
              select: { studentId: true, studentGroupId: true },
            })
          : Promise.resolve([] as Array<{ studentId: string; studentGroupId: string }>),
      ]);
      for (const id of missingHome) this.home.set(this.basisKey(basis, id), []);
      for (const id of missingMembers) this.members.set(id, []);
      for (const row of homeRows) if (row.studentGroupId) this.home.get(this.basisKey(basis, row.studentGroupId))?.push(row);
      for (const row of memberRows) this.members.get(row.studentGroupId)?.push(row);
    }
    return {
      home: ids.flatMap((id) => this.home.get(this.basisKey(basis, id)) ?? []),
      teaching: ids.flatMap((id) => this.members.get(id) ?? []),
    };
  }
}
