import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { analyzeLessonParents, forBigKeyWrite, KEY_PLAN_ROWS, renewKeyPlansForRemoval, ROWS_PER_LESSON } from '../database/plan-hygiene';
import { requireSchoolId } from '../common/utils/request-context';
import { schoolTimezone } from '../cover/cover-context';
import { NotificationsService } from '../notifications/notifications.service';
import { requireDirectReachAnswered } from '../publication/direct-reach';
import { claimYearPublication, enterGrundschemaWrite, isLockTimeout, type PublishMode } from '../publication/publish-mode';
import { grundschemaState } from './grundschema-state';
import { firstScheduleRunning, versionHasRunningFirstSchedule, yearHasRunningFirstSchedule } from '../first-schedule/first-schedule.running';
import { teacherHandoverRunning, versionHasRunningHandover, yearHasRunningHandover } from '../teacher-handover/teacher-handover.running';
import { lockYearForRegeneration, scheduleBusy, SCHEDULE_BUSY } from '../optimization/regeneration-lock';
import { exemptionsOf, keepExemptions } from './lesson-exemption';
import {
  cutBandedHalves,
  cutRunsTheVersionHolds,
  halvesToMove,
  joinBandedHalves,
  joinHalvesTheVersionHolds,
  runsToJoin,
  type LessonOwnership,
  type VersionTemplate,
} from './restore-halves';
import { requireVersionName } from './schedule-version-name';
import {
  handWorkedRows,
  lockYearLessons,
  moveRows,
  ownershipChanges,
  pairTemplates,
  requireHandWorkAccepted,
  rowsStillThere,
  sweepReplacedRows,
  tellFamilies,
  type MovedLesson,
  type TemplateFields,
  type TemplatePairing,
} from './restore-calendar';
import { taughtChange, tellTeachers } from './teacher-notices';
import { clearTrayNotes, noteTrayRows, takeTrayRows, trayWeeksOf, trayWouldTakeAny, type CalendarWeeks, type TrayHold } from './tray-rows';
import { reconcilableRowsSql } from './propagate-template';
import { putLessonsBack, type LessonAsHeld } from '../publication/draft-discard';
import { dayRulesBrought, readRuleWeek, weekRulesOf } from './day-rules-week';
import type { DayRuleWarning } from './day-rules-judge';
import { lunchLackingOnBoard, lunchTakenBy, lunchWorldOf, SCHOOL_WEEKDAYS, type LunchWarning } from './lesson-judge';
import type { PassesLeftOpenWarning } from './master-lessons.service';
import { ACADEMIC_YEAR_NOT_FOUND, SCHEDULE_VERSION_NOT_FOUND, VERSION_SNAPSHOT_INVALID } from '../common/problems';

/**
 * One lesson inside a version snapshot (times as `HH:MM`, dates as
 * `YYYY-MM-DD`).
 */
export interface VersionLesson {
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId?: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isLocked: boolean;
  /**
   * Absent is read as ALL_WEEKS, the same reading `RecurrenceWindow` gives it.
   *
   * Snapshots written before this field was carried have no such key, and no
   * migration can repair them: the blob is the only copy, and the master
   * lessons it was taken from have since been edited or restored over. Those
   * restores already produced ALL_WEEKS, because that is the column default —
   * so reading an absent key that way keeps an old snapshot restoring exactly
   * as it always did, rather than failing on it.
   */
  recurrence?: LessonRecurrence;
  /**
   * Who owns the lesson: false is somebody's handiwork that regeneration must
   * leave standing, true is the optimizer's own output it may replace. Carried
   * through the snapshot rather than re-decided on the way out, because a
   * restore that stamped a fixed value would hand every lesson in the year to
   * the machine (or take every one from it) as a side effect of restoring.
   *
   * Absent is read as false, which is a choice about which way to be wrong on
   * snapshots stored before the field was carried. Read absent as true and an
   * old snapshot signs the whole year over to the optimizer, which deletes the
   * handmade lessons on its next run — and restoring the same version again
   * only feeds them back into the same shredder, since the blob still has no
   * key. Read as false it preserves too much instead: a generated lesson lives
   * on, in front of the administrator, who can see it and remove it. Same
   * direction the column's own default leans, for the same reason.
   *
   * Rejected: reproducing the migration's backfill here (ALL_WEEKS with no
   * dates = the machine's) so an old snapshot classifies exactly as the rows it
   * was taken from. Tempting, but it re-implements in a second place the guess
   * the column exists to abolish, and it demotes a lesson an admin placed by
   * hand after the migration — whose row plainly says false — the first time a
   * pre-change snapshot is restored over it.
   */
  isGenerated?: boolean;
  /**
   * Förlagda poster: Generera wrote it from a förläggning on its timplanspost
   * (MasterLesson.fromPlacement), locked, and the next Generera writes it
   * again. Carried so a restore puts it back as such: dropped, it came back as
   * an ordinary lock beside its förläggning, and every Generera of the school
   * was refused for a clash with itself (review of #293, MEDEL-2). Absent is
   * false, which for a snapshot from before the field is the truth: no
   * förläggning existed yet.
   */
  fromPlacement?: boolean;
  /**
   * Set aside on the tray: occupies nothing, and its day and time are only a
   * memory of where it was. Carried because a restore that dropped it put
   * every parked lesson back at that remembered slot — which by then may
   * belong to another lesson, since freeing it is what parking is for — and
   * a restore runs no clash check to stop it.
   *
   * Absent is read as false. For a snapshot stored before the tray existed
   * (3ddc70d) that is not a guess but the truth: no lesson could be parked
   * yet. Snapshots stored since, and before this field was carried, lost the
   * flag on whichever lessons were on the tray when they were taken, and
   * nothing can say which those were — the blob is the only copy. For them
   * false is still the side to be wrong on: an un-parked lesson lands on the
   * grid, where a clash it makes is shown and it can be lifted back. Read
   * absent as true and an old snapshot restores the whole year onto the tray
   * — nothing to publish, nothing fixed for the solver, an empty SS12000
   * feed — to recover the few lessons that were set aside at the time.
   *
   * Rejected: re-parking, on restore, an absent-key lesson whose remembered
   * slot clashes with the rest of the snapshot. That guesses the flag from a
   * symptom, in a path with no clash check of its own to borrow, and the
   * administrator — not the restore — knows whether the lesson was set aside.
   */
  isParked?: boolean;
  /**
   * Only on a lesson on the tray: which lesson it was and the weeks it had rows in the calendar when the version was saved (CalendarWeeks; an empty
   * list for none). A restore gives the lesson back those rows and no others (tray-rows.ts): without it a lesson published after the save was moved, with
   * its new rows, to the time the tray remembers, where it had never stood. Absent on a version saved before it was recorded: there the restore takes the
   * rows made since the save.
   */
  calendarWeeks?: CalendarWeeks;
  /**
   * Undantag med flit: the rules of the board the lesson stands against on purpose (`FRAME`, `LUNCH`). Carried so a restore puts the lesson
   * back as the exemption it was, locked as it stands in the snapshot: dropped, the lesson came back outside its ramtid with nothing to say why
   * and the next hand edit of it was refused. Said only on a lesson that has one, so a snapshot of a school with none is the blob it always was;
   * absent is none, which for a snapshot from before the column is the truth.
   */
  exemptFrom?: string[];
  /**
   * The lesson's id as the year had it when the version was saved, said only on a lesson that is in a band (a lesson cut from another, or one that another was cut from): the
   * name `splitOfId` of the lessons cut from it gives. It is no key into the year: the lessons of a restore are paired by what they are (pairTemplates), and an id here means "the
   * lesson this row was", for the band to be read through the pairing. Absent is no band, which for a version saved before the band is the truth for a lesson that was never cut and,
   * for one that was, the loss the restore had (E6-2b, del 3).
   */
  id?: string;
  /**
   * The band (MasterLesson.splitOfId): the `id` of the lesson of this version that this one was cut from. Said only on a lesson that has one and whose original is in the version.
   * A restore that makes this lesson gives it the band to the lesson it paired the original with, so that a lesson the year has whole and the version holds in halves is cut and
   * not cut short: the rows of the later half follow it, with their vikarie and notes (restore-halves.ts, cutBandedHalves).
   */
  splitOfId?: string | null;
  /** Absent or null means "from the start of the academic year". */
  startDate?: string | null;
  /** Absent or null means "until the year ends". */
  endDate?: string | null;
  extraGroupIds?: string[];
  studentIds?: string[];
  /**
   * Said by Ta bort i mängd on the lessons it removed, and by nothing else: its Ångra (bulk/restore) puts back only lessons that carry it, so that no version a
   * person saved can be used to put a lesson back (g683c F4). `rows` are the calendar rows the lesson had when it was removed: those the removal left without a
   * lesson (cancelled, held, with attendance) are knit to it again (F1), and `createdAt` is the lesson's own (F3).
   */
  removed?: { rows: string[]; createdAt: string };
}

/**
 * What a restore did to the published calendar (Direkt only, in every Direkt restore, with zeros for a year with nothing published; absent in Utkast, where the
 * published rows stay until a publication settles them): the rows that stand under a lesson the version holds unchanged (the lesson is kept, and so are
 * they: `kept` counts them), the rows of a
 * lesson that was moved and now stand in its new place, the rows taken off the calendar, how many of those somebody had worked on by hand, and how many
 * people were told. restore-calendar.ts says why.
 */
export type RestoredCalendar = {
  kept: number;
  moved: number;
  removed: number;
  handChanged: number;
  /** Of `handChanged`, the rows that stay and let go of a pupil's move for the day. */
  lapsed: number;
  /** The pupils and guardians who were sent SCHEDULE_CHANGED for the lessons that moved or went, each once. */
  told: number;
  /**
   * Lessons the restore put on the board, made or taken off the tray, that have no row ahead in the calendar: a restore lays none, a publication does. Only in a
   * year that has been published, and absent when there are none.
   */
  unlaid?: number;
};

/** What a restore in Utkast did to the draft's lessons: kept as they are, written over in place (moved), made, and deleted. */
interface DraftReplaced {
  kept: number;
  moved: number;
  made: number;
  removed: number;
}

/**
 * What the school has accepted that a restore may take: the number of published lessons somebody had worked on, as the refusal that asked
 * (409 RESTORE_LOSES_HAND_WORK) said it. A restore that takes more than that is refused again, with the new number.
 */
export interface RestoreAcceptance {
  confirmHandChanged?: number;
  /** The year's grundschema (grundschema-state.ts) as the thing taken back left it: the restore goes only while the year still holds it. */
  expectedState?: string;
}

/** An Ångra whose year has been written since: the version stays in Versioner, and nothing is restored. */
export const RESTORE_CHANGED_SINCE = 'RESTORE_CHANGED_SINCE';

/** A version's lesson with its two clocks parsed, as the restore writes it. */
type RestoreRow = Omit<VersionLesson, 'startTime' | 'endTime'> & { startTime: Date; endTime: Date };

/** The columns a restore may write over on a lesson the year holds: those of its place (placeChanges) and those of its ownership (ownershipChanges). */
interface LessonColumns {
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  isParked: boolean;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  isLocked: boolean;
  isGenerated: boolean;
  fromPlacement: boolean;
  exemptFrom: string[];
}

/** What one lesson is written over with: the columns that differ, and none of the others. */
interface LessonChange {
  id: string;
  data: Partial<LessonColumns>;
}

export interface RestoreResult {
  restoredLessons: number;
  safetyVersionId: string;
  calendar?: RestoredCalendar;
  /** How many halves of a lesson the restore put together (restore-halves.ts) so that it could write the version's lessons: absent when it joined none (g566b L-4). */
  joinedHalves?: number;
  /**
   * What the restored week breaks and the week before it did not: class-days with no lunch break (LUNCH_BREAK_TAKEN), lessons on a rast
   * (LESSON_ON_RAST) and days past "Max lektioner per dag" (DAY_CAP_PASSED). Said, never refused; absent when there is nothing to say.
   */
  warnings?: Array<LunchWarning | DayRuleWarning | PassesLeftOpenWarning>;
}

export interface ScheduleVersionSummary {
  id: string;
  academicYearId: string;
  name: string;
  lessonCount: number;
  createdAt: string;
}

/**
 * The name of the version a restore saves of what it replaces: `Före återställning av "Före vårjusteringar"`. In Swedish, as every other name the system
 * gives a version ("Före byte", "Före salsoptimering", "Publicering …"): the list is one language, and the web says the reader's own for this one
 * (web/lib/version-name.ts, which reads the name back by this shape).
 */
export const safetyVersionName = (name: string): string => `Före återställning av "${name}"`;

/**
 * How long a restore may take: Prisma's own 15 s is a hand edit's, and a restore of a year with tens of thousands of published rows is the
 * publication's kind of work (it moves and takes rows as one write, g522 L-4). It holds the year's lock the whole time, and a writer that
 * meets it waits 5 s and is told SCHEDULE_BUSY.
 */
const RESTORE_TIMEOUT_MS = 60_000;

/**
 * Named snapshots of the master timetable. A snapshot copies every master
 * lesson of the academic year into a JSON blob; restoring replaces the live
 * timetable with the snapshot (and is itself preceded by an automatic
 * safety snapshot, so a restore can always be reverted).
 */
@Injectable()
export class ScheduleVersionsService {
  private readonly logger = new Logger(ScheduleVersionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(
    academicYearId: string,
    user: AuthenticatedUser,
  ): Promise<ScheduleVersionSummary[]> {
    const versions = await this.prisma.queryWithRls(user, (db) =>
      db.scheduleVersion.findMany({
        where: { academicYearId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          academicYearId: true,
          name: true,
          lessonCount: true,
          createdAt: true,
        },
      }),
    );
    return versions.map((version) => ({
      ...version,
      createdAt: version.createdAt.toISOString(),
    }));
  }

  async create(
    academicYearId: string,
    name: string,
    user: AuthenticatedUser,
  ): Promise<ScheduleVersionSummary> {
    const named = requireVersionName(name);
    return this.prisma.withRls(user, (tx) =>
      this.snapshotInTransaction(tx, academicYearId, named, user),
    );
  }

  async get(
    versionId: string,
    user: AuthenticatedUser,
  ): Promise<ScheduleVersionSummary & { lessons: VersionLesson[] }> {
    return this.prisma.withRls(user, async (tx) => {
      const version = await tx.scheduleVersion.findUnique({
        where: { id: versionId },
        select: {
          id: true,
          academicYearId: true,
          name: true,
          lessonCount: true,
          createdAt: true,
          lessons: true,
        },
      });
      if (!version) {
        throw new NotFoundException({ message: 'Schedule version not found.', code: SCHEDULE_VERSION_NOT_FOUND });
      }
      return {
        id: version.id,
        academicYearId: version.academicYearId,
        name: version.name,
        lessonCount: version.lessonCount,
        createdAt: version.createdAt.toISOString(),
        lessons: version.lessons as unknown as VersionLesson[],
      };
    });
  }

  /** `also`: what the caller writes in the restore's own transaction, after it (F1's Ångra allt marks its run). What it throws takes the restore back. */
  async restore(versionId: string, user: AuthenticatedUser, accepted: RestoreAcceptance = {}, also?: (tx: PrismaClient) => Promise<void>): Promise<RestoreResult> {
    try {
      return await this.restoreInTransaction(versionId, user, accepted, also);
    } catch (error) {
      // The 5 s of lockYearForRegeneration holds for the rest of the transaction, the COMMIT too: the constraint that refuses a double booking takes the
      // year's lock for the lessons there (ML409, 20270331090000), and a confirmation in progress that holds it past the 5 s ends the restore with
      // a 55P03 from the commit, which no catch inside the body sees. The same answer as for a row a hand edit holds, with nothing written (g675 I-3).
      if (isLockTimeout(error)) throw scheduleBusy(SCHEDULE_BUSY);
      throw error;
    }
  }

  private restoreInTransaction(versionId: string, user: AuthenticatedUser, accepted: RestoreAcceptance, also?: (tx: PrismaClient) => Promise<void>): Promise<RestoreResult> {
    return this.prisma.withRls(user, async (tx) => {
      // The publication lock and the mode, first (publish-mode.ts). In DRAFT the
      // delete below records the published rows of the replaced masters for the
      // next publish, and the restore writes no calendar row. In DIRECT it
      // carries the restore to the calendar itself (restore-calendar.ts).
      const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
      const version = await tx.scheduleVersion.findUnique({
        where: { id: versionId },
        select: {
          id: true,
          schoolId: true,
          academicYearId: true,
          name: true,
          lessons: true,
          createdAt: true,
        },
      });
      if (!version) {
        throw new NotFoundException({ message: 'Schedule version not found.', code: SCHEDULE_VERSION_NOT_FOUND });
      }

      // The year's regeneration lock, second, as Generera's persist and a
      // schemaförslag apply take it (optimization/regeneration-lock.ts). A
      // restore replaces the whole year: run beside an apply, its delete
      // skipped the rows the apply was inserting and then recreated the
      // version on top of them, and both commits stood. Queued for 5 s, then
      // 409 SCHEDULE_BUSY with nothing written. The version is read first only
      // because it is what names the year; versions are never edited.
      await lockYearForRegeneration(tx, version.academicYearId, SCHEDULE_BUSY);
      // Not while Lägg ett första schema holds the year (asked under the year's lock, which its start takes too): the run would go on on top of a week it has not
      // reckoned with, and lay again what was just taken away. Its own *Ångra allt* comes here only once it has ended.
      if (await yearHasRunningFirstSchedule(tx, version.academicYearId)) throw firstScheduleRunning();
      if (await yearHasRunningHandover(tx, version.academicYearId)) throw teacherHandoverRunning();
      // In Direkt the restore takes and moves rows of the calendar, and a publication of the year lays rows from a reading of the grundschema it made
      // before the restore: run side by side, the restore committed and the publication then laid a lesson's rows as it had been, under a lesson the restore had
      // put on the tray (S2b). The year's publication lock, tried: the one that runs is answered 409 PUBLISH_IN_PROGRESS to the other, and a publication that
      // starts while the restore runs is refused the same way. In Utkast the restore holds the shared side of the school's publication lock, which a publication
      // takes exclusively.
      if (mode === 'DIRECT') await claimYearPublication(tx, version.schoolId, version.academicYearId);
      // The 5 s holds for the rest of the transaction; a row a hand edit holds past it is the same answer, said by restore() above, which also
      // meets the wait at the COMMIT.
      const restored = await this.replaceWithVersion(tx, version, user, mode, accepted);
      await also?.(tx);
      return restored;
    }, { timeoutMs: RESTORE_TIMEOUT_MS });
  }

  /** The body of restore(), under its locks. */
  private async replaceWithVersion(
    tx: PrismaClient,
    version: { id: string; schoolId: string; academicYearId: string; name: string; lessons: Prisma.JsonValue; createdAt: Date },
    user: AuthenticatedUser,
    mode: PublishMode,
    accepted: RestoreAcceptance,
  ): Promise<RestoreResult> {
    // The year's lessons are held FOR UPDATE BEFORE the safety version reads them (lockYearLessons, restore-calendar.ts): a hand edit that holds a lesson
    // is waited for here (5 s, then 409 SCHEDULE_BUSY), and one that commits while the restore waits is in the safety version. Held after it, the edit
    // was written over by the restore and was in neither the version the restore made nor the one it restored (g543, mätt: a room set during the wait).
    await lockYearLessons(tx, version.academicYearId);

    // Asked under the year's lock and the lessons' own, so that nothing is written between the look and the restore.
    if (accepted.expectedState !== undefined && (await grundschemaState(tx, version.academicYearId)) !== accepted.expectedState) {
      throw new ConflictException({
        message: 'Schemat har ändrats sedan dess, så Ångra går inte: det som gjorts efteråt skulle försvinna. Versionen från före finns i Versioner.',
        code: RESTORE_CHANGED_SINCE,
      });
    }

    // Safety net: snapshot the current timetable before replacing it.
    const safety = await this.snapshotInTransaction(tx, version.academicYearId, safetyVersionName(version.name), user);

    // No judge puts a version's lessons back, so the break a restored week takes of a class is said by comparing it with the week it replaces, both read from the database.
    const lunchWorld = await lunchWorldOf(tx, user, version.academicYearId, version.schoolId);
    const lackedBefore = lunchWorld === null ? [] : await lunchLackingOnBoard(tx, lunchWorld, SCHOOL_WEEKDAYS);
    // The rasts and "Max lektioner per dag" are said the same way: the week before and the week after (day-rules-week.ts).
    const weekRules = await weekRulesOf(tx, version.academicYearId, version.schoolId);
    const weekBefore = weekRules === null ? null : await readRuleWeek(tx, weekRules);

    const lessons = version.lessons as unknown as VersionLesson[];
    if (!Array.isArray(lessons)) {
      throw new BadRequestException({ message: 'Version snapshot is malformed.', code: VERSION_SNAPSHOT_INVALID });
    }

    // Every time is parsed before the wipe. A throw would roll the
    // transaction back either way; what parsing first buys is that a damaged
    // snapshot is refused while nothing has been deleted yet, instead of
    // somewhere in the middle of the inserts — where the old parser's
    // Invalid Date met Prisma's own validation and came back as the filter's
    // anonymous 400, and a missing key as a TypeError and a 500.
    const rows = lessons.map(parsedRow);

    // Direkt: the restore is carried to the calendar in this transaction (restore-calendar.ts), whether the year has published rows or not: a lesson the
    // version holds unchanged is kept as it is either way (its id is its activity's id in the SS12000 flow), and with no rows the restore moves and takes
    // none, asks nobody and tells nobody (g531 L-1). In Utkast the draft is made the version's lesson by lesson, each lesson the version still holds keeping
    // its id (replaceKeepingIds, E9 g534): the calendar is left to the publication that settles it.
    let calendar: RestoredCalendar | undefined;
    let masters: DraftReplaced | undefined;
    let joinedHalves = 0;
    // Passes the restore's move left with nobody because a day's decision keeps the new teacher off them (Direkt: Utkast writes no row).
    let leftOpen = 0;
    if (mode === 'DIRECT') {
      ({ joinedHalves, leftOpen, ...calendar } = await this.replaceCarryingCalendar(tx, version, rows, accepted, user.userId));
    } else {
      ({ joinedHalves, ...masters } = await this.replaceKeepingIds(tx, version, rows));
    }

    await tx.scheduleChangeLog.create({
      data: {
        schoolId: version.schoolId,
        academicYearId: version.academicYearId,
        actorId: user.userId ?? null,
        action: 'RESTORE',
        after: {
          versionId: version.id,
          versionName: version.name,
          restoredLessons: lessons.length,
          safetyVersionId: safety.id,
          ...(calendar ? { calendar } : {}),
          ...(joinedHalves > 0 ? { joinedHalves } : {}),
        },
      },
    });

    this.saidWhenCommitted(
      tx,
      `Schedule version restored [version=${version.id}, lessons=${lessons.length}${
        calendar ? `, calendarKept=${calendar.kept}, calendarMoved=${calendar.moved}, calendarRemoved=${calendar.removed}, told=${calendar.told}` : ''
      }${masters ? `, mastersKept=${masters.kept}, mastersMoved=${masters.moved}, mastersMade=${masters.made}, mastersRemoved=${masters.removed}` : ''}${joinedHalves > 0 ? `, joinedHalves=${joinedHalves}` : ''}]`,
    );

    const warnings: Array<LunchWarning | DayRuleWarning | PassesLeftOpenWarning> = [
      // First: a pass with nobody is the one of these that is about today's calendar.
      ...(leftOpen > 0 ? [{ code: 'TEACHER_AWAY_PASSES_OPEN' as const, params: { count: leftOpen } }] : []),
      ...(lunchWorld === null ? [] : lunchTakenBy(lackedBefore, await lunchLackingOnBoard(tx, lunchWorld, SCHOOL_WEEKDAYS))),
      ...(weekRules === null ? [] : await dayRulesBrought(tx, user, weekRules, weekBefore!, await readRuleWeek(tx, weekRules))),
    ];
    return {
      restoredLessons: lessons.length,
      safetyVersionId: safety.id,
      ...(calendar ? { calendar } : {}),
      ...(joinedHalves > 0 ? { joinedHalves } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  /**
   * A line that says a version was saved or restored, said when the transaction has COMMITTED and not before (g525): a restore can be refused at the commit (the database's own rule against a
   * double booking, ML409), and the log must not say that a restore happened that did not. A caller outside a transaction has no commit to wait for, and it is said at once.
   */
  private saidWhenCommitted(tx: PrismaClient, line: string): void {
    if (!this.prisma.onCommit(tx, async () => this.logger.log(line))) this.logger.log(line);
  }

  /**
   * DIRECT's restore of a year that has published rows, as a hand edit of each lesson would have done it (restore-calendar.ts): a lesson the
   * version holds unchanged is kept as it is, and a lesson it holds in another place is written over in place (writeVersionLessons), both under their
   * ids (a lesson's id is its activity's id in the SS12000 flow and the key its published rows hang on); a lesson only the version has is made;
   * the rows of a lesson that was moved are moved to its new place; the rows of a lesson the version has no counterpart for are taken off, and then the
   * lesson goes (first of all the writes, g543 L-2); the school is asked as any change in Direkt that reaches families asks, and again when rows somebody
   * had worked on go.
   */
  private async replaceCarryingCalendar(
    tx: PrismaClient,
    version: { id: string; schoolId: string; academicYearId: string; createdAt: Date },
    rows: ReadonlyArray<RestoreRow>,
    accepted: RestoreAcceptance,
    actorId: string | undefined,
  ): Promise<RestoredCalendar & { joinedHalves: number; leftOpen: number }> {
    // The lessons are held since the restore began (replaceWithVersion), before they are read and before a row moves: a publication in Direkt takes no lock on the year (restore-calendar.ts).
    const read = await readYearLessons(tx, version.academicYearId);
    const { ownershipOf } = read;
    const restored = rows.map(templateOfRow);
    const saved = rows.map((row, index) => bandOfRow(row, restored[index]!));
    // One instant for everything the restore asks of the calendar ("has it begun"), and the school's clock for where a moved row lands.
    const now = new Date();
    const timezone = await schoolTimezone(tx, version.schoolId);
    // Halvor av en lektion som delats från en vecka och som versionen håller som en lektion slås ihop först (restore-halves.ts): annars tar en halva lektionens rader och den andra går.
    // Först de som är lika i allt utom veckorna, sedan, med bandet (splitOfId), de som skiljer sig åt: deras rader flyttas som lektionen versionen håller och går till den första halvan.
    const equal = await joinHalvesTheVersionHolds(tx, read.current, restored);
    // And the halves that make the whole the version's own halves make, cut at another date than the version's (the omsnitt, g642 F2): they are put together here and cut again after, so that the rows
    // of the weeks between the two cuts change lesson between the halves and are not taken.
    const bandedRuns = runsToJoin(equal.current, saved);
    // The hand work on the rows of the halves that are moved, read before a row moves: a row's room is compared with the room of the lesson it hangs on.
    const joinedFrom = halvesToMove(bandedRuns).map((half) => half.id);
    const handWorkedJoined = await handWorkedRows(tx, joinedFrom, now);
    const band = await joinBandedHalves(tx, equal.current, bandedRuns, { schoolId: version.schoolId, academicYearId: version.academicYearId, timezone, now });
    // And the other way: a lesson the year has whole that the version holds in halves (it was saved after a cut) is cut in the same halves, the rows of each half's days given to it with their
    // vikarie and notes, so that the pairing finds each half and the restore does not take the later half's rows and make the half anew.
    const cut = await cutBandedHalves(tx, band.current, cutRunsTheVersionHolds(band.current, saved), { rows: true, now });
    for (const made of cut.made) ownershipOf.set(made.id, made);
    const { current } = cut;
    const pairing = pairTemplates(current, restored, rows.map((row) => row.calendarWeeks?.lesson));
    const currentOf = new Map(current.map((lesson) => [lesson.id, lesson]));

    // The hand work on the rows the restore can take or move, read BEFORE a lesson is written: a row's room is compared with the room of the lesson it hangs
    // on, and a lesson that is written over in place has the new room when the restore has been at it.
    const movedFrom = pairing.from.flatMap((match) => (match !== null && !match.exact ? [match.id] : []));
    // The lessons the version has on the tray, moved or not: the rows they did not have when it was saved go (tray-rows.ts).
    const tray = trayHoldsOf(version, rows, restored, pairing);
    const trayUnmoved = pairing.from.flatMap((match, index) => (match !== null && match.exact && restored[index]!.isParked ? [match.id] : []));
    // That read joins the rows with their lessons: for a MasterLessons analysed while it was next to empty it was planned as a loop that read the lessons through once for each row
    // (6 510 rows and 150 lessons: 490 000 rows read and a second in the one statement; ten times the school is a hundred times that). The parents are analysed first.
    if ((movedFrom.length + trayUnmoved.length + pairing.replaced.length) * ROWS_PER_LESSON >= KEY_PLAN_ROWS) await analyzeLessonParents(tx);
    const handWorked = [...handWorkedJoined, ...(await handWorkedRows(tx, [...movedFrom, ...trayUnmoved, ...pairing.replaced], now))];

    // The rows of the lessons that go are taken first, and then the lessons themselves, before a lesson is written over or made (g543, L-2: a lesson that the
    // version puts in the place of one that goes would otherwise stand beside it for the length of the restore, and a rule against two lessons of a class at once,
    // an EXCLUDE on MasterLessons, would refuse a restore whose end state is allowed). The rows go before their lesson because it is by the lesson they are found:
    // deleted first, the lesson's rows would only be let go of (SET NULL) and stand in the calendar as orphans. What has happened stays, as before.
    // Both removals take rows with them by key (the dated rows and what hangs on them, ON DELETE CASCADE): a lesson is some forty rows of a year, and the plans of those keys
    // are made against the tables as they are now when it is thousands (plan-hygiene.ts, L-1).
    const swept = await forBigKeyWrite(tx, pairing.replaced.length * ROWS_PER_LESSON, async () => {
      const taken = await sweepReplacedRows(tx, pairing.replaced, now);
      await this.deleteReplaced(tx, version.academicYearId, pairing.replaced);
      return taken;
    });
    const since = await takeTrayRows(tx, tray, now);
    // A note a draft left (Utkast, then Direkt) is of a calendar this restore has now brought about: nothing waits.
    if (read.noted > 0) await clearTrayNotes(tx, version.academicYearId);

    // A lesson the version holds unchanged IS the lesson the year has, and one it holds in another place is the same lesson moved: neither is made again under
    // a new id (g527, and C of g534). The id is the activity's id in the SS12000 flow and the key the published rows hang on, so a lesson made anew was filed as
    // gone and as new, and every one of its events moved to the new activity; written over in place, the activity is a changed one and the rows never leave
    // their lesson. What the key leaves out (the lock, who owns the lesson, a förläggning, an exemption) is set to the version's, where it differs.
    const written = await this.writeVersionLessons(tx, version, rows, pairing, { ownershipOf, currentOf });

    // The rows of a lesson that is kept stand under it still: counted, not moved.
    const keptIds = pairing.from.flatMap((match) => (match !== null && match.exact ? [match.id] : []));
    const kept = keptIds.length === 0 ? 0 : await tx.calendarLesson.count({ where: { masterLessonId: { in: keptIds } } });

    const movedLessons: MovedLesson[] = pairing.from.flatMap((match, index) =>
      match !== null && !match.exact ? [{ from: currentOf.get(match.id)!, to: { id: match.id, ...restored[index]! } }] : [],
    );
    // The rows of the lessons that moved follow them: each lesson's LEAD rows are taken and put back (every one checked against its row by key) and the rows that cannot follow are deleted with
    // what hangs on them (g580). A restore that only moves lessons has taken none above, so the lessons are analysed and the plans thrown away here when these are thousands too, unless the removal above did it.
    if (movedLessons.length * ROWS_PER_LESSON >= KEY_PLAN_ROWS && pairing.replaced.length * ROWS_PER_LESSON < KEY_PLAN_ROWS) await renewKeyPlansForRemoval(tx);
    const moves = await moveRows(tx, movedLessons, { schoolId: version.schoolId, academicYearId: version.academicYearId, timezone, now });
    const still = await rowsStillThere(tx, handWorked);
    const counts = {
      moved: moves.moved + band.moves.moved,
      removed: moves.removed + band.moves.removed + swept.count + since.count,
      handChanged: handWorked.length - still.intact,
      lapsed: still.present - still.intact,
    };

    // Published lessons moved or taken off the calendar reach families: asked of the school once, and the throw rolls the restore back whole,
    // the safety version too. Then the question that is asked every time: lessons somebody had worked on go.
    await requireDirectReachAnswered(tx, {
      academicYearId: version.academicYearId,
      mode: 'DIRECT',
      reached: counts.moved + counts.removed,
      detail: counts,
    });
    requireHandWorkAccepted(counts, accepted.confirmHandChanged);

    // Everybody the moved or taken rows reach is told, as a hand edit tells them: a moved lesson by its place now, a lesson that went by the
    // place it had. After both questions, so that a refused restore writes no notice (and the throw would roll them back anyway).
    const reachedNow = new Set(moves.reached);
    const reached = [
      ...pairing.from.flatMap((match, index) =>
        match !== null && !match.exact && reachedNow.has(match.id) ? [{ id: match.id, ...restored[index]! }] : [],
      ),
      ...band.reachedBy,
      ...[...swept.lessons, ...since.lessons].map((id) => currentOf.get(id)!),
    ];
    const told = await tellFamilies(tx, this.notifications, version.schoolId, reached);
    // The lessons' teachers too, before and after (teacher-notices.ts): of halves that were put together, whoever held any of them.
    const heldBefore = new Map(bandedRuns.map((run) => [run.first.id, [run.first, ...run.later].flatMap((half) => [half.teacherId, half.coTeacherId])]));
    await tellTeachers(tx, this.notifications, {
      schoolId: version.schoolId,
      actorId,
      changes: [
        ...pairing.from.flatMap((match, index) => {
          if (match === null || match.exact || !reachedNow.has(match.id)) return [];
          const before = currentOf.get(match.id)!;
          return [taughtChange(match.id, restored[index]!, [before.teacherId, before.coTeacherId])];
        }),
        ...band.reachedBy.map((lesson) => taughtChange(lesson.id, lesson, heldBefore.get(lesson.id))),
        ...[...swept.lessons, ...since.lessons].map((id) => taughtChange(id, currentOf.get(id)!)),
      ],
    });

    // What the restore put on the board and the calendar does not have (asked after the moves: a lesson lifted from the tray may have rows that followed it).
    const lifted = pairing.from.flatMap((match, index) => (match !== null && !restored[index]!.isParked && currentOf.get(match.id)!.isParked ? [match.id] : []));
    const unlaid = await unlaidOf(tx, version.academicYearId, [...written.madeIds, ...lifted], now);

    return { kept, ...counts, told, ...(unlaid > 0 ? { unlaid } : {}), joinedHalves: equal.joined + band.joined, leftOpen: moves.leftOpen + band.moves.leftOpen };
  }

  /**
   * UTKAST's restore (E9, g534): the draft is made the version's, and a lesson the version still holds is the lesson the draft has, under its own id.
   *
   * The restore used to delete the year's lessons and make the version's anew, and publication knows a lesson by its id (carryDraft reads the published
   * snapshot by master id): every lesson looked deleted and every one new. The published rows of every old lesson were recorded for the next
   * publication (PublicationPendingRemovals, a row each: 130 for three lessons) to adopt by content, a lesson that had moved had no exact instance to be
   * adopted by and lost its vikarie, its room for a day and its notes (43 rows taken, 43 laid bare), and SS12000 filed every activity as gone and born again
   * (g534 measured all three). Now, with the same pairing as Direkt's restore (restore-calendar.ts, pairTemplates):
   *
   *   - a lesson the version holds unchanged is kept as it is, and takes the lock, the owner, the förläggning and the exemptions of the version where they
   *     differ: nothing is recorded, nothing is adopted, the activity does not move;
   *   - a lesson the version holds in another place (teacher, room, weekday, clock, weeks, tray) is the same lesson moved, and is WRITTEN OVER IN PLACE
   *     under its id: the publication then sees what it sees of a hand edit in Utkast, a lesson whose slot has changed, and moves its published rows with
   *     the one move rule, the vikarie and the room of a day with them;
   *   - a lesson the version has no counterpart for is deleted (its published rows are recorded, adopted or taken at the next publication, as they
   *     are for any lesson the draft deletes), and a lesson only the version has is made.
   *
   * The calendar is not touched here, nobody is asked and nobody is told: the published rows stay as they are and the publication that settles them
   * does all three. The exemptions are written the way a discard of a draft writes them (keepExemptions): a lesson put back across a changed time keeps
   * the exemption the version gave it, and the trigger that ends an exemption when a lesson moves does not decide for the restore.
   */
  private async replaceKeepingIds(
    tx: PrismaClient,
    version: { id: string; schoolId: string; academicYearId: string; createdAt: Date },
    rows: ReadonlyArray<RestoreRow>,
  ): Promise<DraftReplaced & { joinedHalves: number }> {
    const read = await readYearLessons(tx, version.academicYearId);
    const { ownershipOf } = read;
    const restored = rows.map(templateOfRow);
    const saved = rows.map((row, index) => bandOfRow(row, restored[index]!));
    // The halves of a lesson that the version holds as one (restore-halves.ts) are put together first, with no row touched: the published rows stay where they are, and the publication that
    // carries the draft takes the rows of the halves that went (recorded by the database) into the lesson that stays.
    // The halves that the version holds as the lesson they make together, cut at another date than the version's, are put together the same way, and cut again below (the omsnitt, g642 F2).
    const joined = await joinBandedHalves(tx, read.current, runsToJoin(read.current, saved, { keepPlace: true }));
    // And a lesson the draft has whole that the version holds in halves is cut in them, with the band: the publication that carries the draft moves the rows of each half's weeks to it (split-band.ts).
    const cut = await cutBandedHalves(tx, joined.current, cutRunsTheVersionHolds(joined.current, saved), { rows: false, now: new Date() });
    for (const made of cut.made) ownershipOf.set(made.id, made);
    const { current } = cut;
    const currentOf = new Map(current.map((lesson) => [lesson.id, lesson]));
    const pairing = pairTemplates(current, restored, rows.map((row) => row.calendarWeeks?.lesson));
    // The lessons the version has no counterpart for go FIRST, before a lesson is written over or made: a lesson that the version puts in the place of one
    // that goes (a Monday lesson moved to the hour of the lesson the version leaves out) would otherwise stand beside it for the length of the restore, and a
    // rule against two lessons of a class at once (an EXCLUDE on MasterLessons, the phase that is to come) would refuse a restore whose end state is allowed.
    // Their published rows are recorded by the trigger as before, and nothing below depends on them being there (g543, L-2).
    await this.deleteReplaced(tx, version.academicYearId, pairing.replaced);
    const { madeIds: _made, ...written } = await this.writeVersionLessons(tx, version, rows, pairing, { ownershipOf, currentOf });
    // What each lesson the version has on the tray may keep, for the publication to act on (S2b, tray-rows.ts). Written last: a lesson that has been parked or laid by
    // the write above ends an earlier note (the database's trigger). A lesson made anew has no rows, and none is noted for it.
    await noteTrayRows(tx, version.academicYearId, trayHoldsOf(version, rows, restored, pairing));
    return { ...written, removed: pairing.replaced.length, joinedHalves: joined.joined };
  }

  /**
   * What both modes do to the lessons of the year, in the order of the version (E9, g534 and C): a lesson the version holds unchanged is kept as it is and
   * takes the lock, the owner, the förläggning and the exemptions of the version where they differ (ownershipChanges); a lesson it holds in another place
   * is written over IN PLACE under its id, the columns that differ (placeChanges) and the same four; a lesson only the version has is made. Nothing is
   * written where nothing differs, so that a restore that changes nothing writes nothing. `keepExemptions` is said before the first write: the trigger that
   * ends an exemption when a lesson moves (MasterLessons_exemption_ends) must not decide for the restore, which writes the version's exemption where it
   * differs and leaves the one a lesson already has where it does not.
   */
  private async writeVersionLessons(
    tx: PrismaClient,
    version: { id: string; schoolId: string; academicYearId: string },
    rows: ReadonlyArray<RestoreRow>,
    pairing: TemplatePairing,
    held: {
      ownershipOf: ReadonlyMap<string, { id: string; isLocked: boolean; isGenerated: boolean; fromPlacement: boolean; exemptFrom: string[] }>;
      currentOf: ReadonlyMap<string, TemplateFields>;
    },
  ): Promise<{ kept: number; moved: number; made: number; madeIds: string[] }> {
    const done = { kept: 0, moved: 0, made: 0 };
    const changed: LessonChange[] = [];
    const made: Prisma.MasterLessonUncheckedCreateInput[] = [];
    // The band the version saved, through the pairing: the lesson the year has for each lesson of the version that is in a band (a lesson made gets its id here, so that a half cut from a half
    // that is made as well is joined to it). A lesson made is cut from the lesson the year has for the one it was cut from; a lesson the pairing wrote over keeps the band it has.
    const yearIdOf = new Map<string, string>();
    const madeIds = new Map<number, string>();
    for (const [index, lesson] of rows.entries()) {
      const match = pairing.from[index];
      const id = match ? match.id : randomUUID();
      if (!match) madeIds.set(index, id);
      if (lesson.id) yearIdOf.set(lesson.id, id);
    }
    for (const [index, lesson] of rows.entries()) {
      const match = pairing.from[index];
      if (match === null || match === undefined) {
        const id = madeIds.get(index)!;
        const original = lesson.splitOfId ? yearIdOf.get(lesson.splitOfId) : undefined;
        made.push({ ...masterLessonData(version, lesson), ...(lesson.id ? { id } : {}), ...(original !== undefined && original !== id ? { splitOfId: original } : {}) });
        done.made += 1;
        continue;
      }
      if (match.exact) done.kept += 1;
      else done.moved += 1;
      const data = {
        ...(match.exact ? {} : placeChanges(held.currentOf.get(match.id)!, lesson)),
        ...ownershipChanges(held.ownershipOf.get(match.id)!, lesson),
      };
      if (Object.keys(data).length > 0) changed.push({ id: match.id, data: data as Partial<LessonColumns> });
    }
    if (changed.length > 0) {
      await keepExemptions(tx);
      await this.writeOver(tx, changed);
    }
    return { ...done, madeIds: made.length > 0 ? await this.makeLessons(tx, made) : [] };
  }

  /**
   * The lessons that differ, written over in ONE statement (E9, "Återställ en version"): it was one `update` for each, 1 500 statements for a year of 60 classes that had moved,
   * some 25 s of the transaction's 60 in round trips alone. A column is written only where the lesson's change names it (the flag beside it), and keeps what it holds otherwise,
   * so the row ends as that `update` left it. `updatedAt` is the API's clock at the write, as Prisma's `update` stamped it. The ids are given beside the join, so that the lessons
   * are read by their key. Fewer rows written than asked for is not a restore: the lessons are held FOR UPDATE since it began (lockYearLessons).
   */
  private async writeOver(tx: PrismaClient, changed: readonly LessonChange[]): Promise<void> {
    const ids = changed.map((change) => change.id);
    const named = (column: keyof LessonColumns) => changed.map((change) => column in change.data);
    const value = <K extends keyof LessonColumns, T>(column: K, as: (v: NonNullable<LessonColumns[K]>) => T) =>
      changed.map((change) => {
        const v = change.data[column];
        return v === undefined || v === null ? null : as(v as NonNullable<LessonColumns[K]>);
      });
    const same = <T>(v: T) => v;
    const clock = (v: Date) => v.toISOString().slice(11, 19);
    const day = (v: Date) => v.toISOString().slice(0, 10);
    const written = await tx.$executeRaw(Prisma.sql`
      UPDATE "MasterLessons" m SET
        "teacherId" = CASE WHEN v."hasTeacher" THEN v."teacherId" ELSE m."teacherId" END,
        "coTeacherId" = CASE WHEN v."hasCoTeacher" THEN v."coTeacherId" ELSE m."coTeacherId" END,
        "roomId" = CASE WHEN v."hasRoom" THEN v."roomId" ELSE m."roomId" END,
        "dayOfWeek" = CASE WHEN v."hasDay" THEN v."dayOfWeek" ELSE m."dayOfWeek" END,
        "startTime" = CASE WHEN v."hasStart" THEN v."startTime" ELSE m."startTime" END,
        "endTime" = CASE WHEN v."hasEnd" THEN v."endTime" ELSE m."endTime" END,
        "isParked" = CASE WHEN v."hasParked" THEN v."isParked" ELSE m."isParked" END,
        "recurrence" = CASE WHEN v."hasRecurrence" THEN v."recurrence"::"LessonRecurrence" ELSE m."recurrence" END,
        "startDate" = CASE WHEN v."hasStartDate" THEN v."startDate" ELSE m."startDate" END,
        "endDate" = CASE WHEN v."hasEndDate" THEN v."endDate" ELSE m."endDate" END,
        "isLocked" = CASE WHEN v."hasLocked" THEN v."isLocked" ELSE m."isLocked" END,
        "isGenerated" = CASE WHEN v."hasGenerated" THEN v."isGenerated" ELSE m."isGenerated" END,
        "fromPlacement" = CASE WHEN v."hasPlacement" THEN v."fromPlacement" ELSE m."fromPlacement" END,
        "exemptFrom" = CASE WHEN NOT v."hasExempt" THEN m."exemptFrom" WHEN v."exemptFrom" = '' THEN ARRAY[]::text[] ELSE string_to_array(v."exemptFrom", ',') END,
        "updatedAt" = ${new Date().toISOString()}::timestamptz
      FROM unnest(
             ${ids}::uuid[],
             ${named('teacherId')}::boolean[], ${value('teacherId', same)}::uuid[],
             ${named('coTeacherId')}::boolean[], ${value('coTeacherId', same)}::uuid[],
             ${named('roomId')}::boolean[], ${value('roomId', same)}::uuid[],
             ${named('dayOfWeek')}::boolean[], ${value('dayOfWeek', same)}::int[],
             ${named('startTime')}::boolean[], ${value('startTime', clock)}::time[],
             ${named('endTime')}::boolean[], ${value('endTime', clock)}::time[],
             ${named('isParked')}::boolean[], ${value('isParked', same)}::boolean[],
             ${named('recurrence')}::boolean[], ${value('recurrence', same)}::text[],
             ${named('startDate')}::boolean[], ${value('startDate', day)}::date[],
             ${named('endDate')}::boolean[], ${value('endDate', day)}::date[],
             ${named('isLocked')}::boolean[], ${value('isLocked', same)}::boolean[],
             ${named('isGenerated')}::boolean[], ${value('isGenerated', same)}::boolean[],
             ${named('fromPlacement')}::boolean[], ${value('fromPlacement', same)}::boolean[],
             ${named('exemptFrom')}::boolean[], ${value('exemptFrom', (v) => v.join(','))}::text[]
           ) AS v("id", "hasTeacher", "teacherId", "hasCoTeacher", "coTeacherId", "hasRoom", "roomId", "hasDay", "dayOfWeek", "hasStart", "startTime", "hasEnd", "endTime",
                  "hasParked", "isParked", "hasRecurrence", "recurrence", "hasStartDate", "startDate", "hasEndDate", "endDate", "hasLocked", "isLocked", "hasGenerated",
                  "isGenerated", "hasPlacement", "fromPlacement", "hasExempt", "exemptFrom")
      WHERE m."id" = ANY(${ids}::uuid[]) AND m."id" = v."id"
    `);
    if (written !== changed.length) throw new Error(`A restore wrote ${written} of ${changed.length} lessons.`);
  }

  /** The lessons only the version has, made: the lessons in one statement, then their extra classes and named pupils in one each (it was a `create` for each lesson). */
  private async makeLessons(tx: PrismaClient, made: readonly Prisma.MasterLessonUncheckedCreateInput[]): Promise<string[]> {
    // A lesson that is joined to another made by a band has its id given (writeVersionLessons); the others are given theirs here.
    const lessons = made.map((data) => ({ id: data.id ?? randomUUID(), data }));
    await tx.masterLesson.createMany({
      data: lessons.map(({ id, data }) => {
        const { extraGroups: _groups, participants: _pupils, ...row } = data;
        return { ...(row as Prisma.MasterLessonCreateManyInput), id };
      }),
    });
    const groups = lessons.flatMap(({ id, data }) =>
      childrenOf(data.extraGroups).map((child) => ({ schoolId: data.schoolId, masterLessonId: id, studentGroupId: (child as { studentGroupId: string }).studentGroupId })),
    );
    if (groups.length > 0) await tx.masterLessonGroup.createMany({ data: groups });
    const students = lessons.flatMap(({ id, data }) =>
      childrenOf(data.participants).map((child) => ({ schoolId: data.schoolId, masterLessonId: id, studentId: (child as { studentId: string }).studentId })),
    );
    if (students.length > 0) await tx.masterLessonStudent.createMany({ data: students });
    return lessons.map((lesson) => lesson.id);
  }

  /** The lessons the version has no counterpart for go, by id: never the whole year. */
  private async deleteReplaced(tx: PrismaClient, academicYearId: string, replaced: readonly string[]): Promise<void> {
    if (replaced.length === 0) return;
    await tx.masterLesson.deleteMany({ where: { academicYearId, id: { in: [...replaced] } } });
  }

  async remove(versionId: string, user: AuthenticatedUser): Promise<{ id: string }> {
    return this.prisma.withRls(user, async (tx) => {
      const version = await tx.scheduleVersion.findUnique({
        where: { id: versionId },
        select: { id: true, academicYearId: true },
      });
      if (!version) {
        throw new NotFoundException({ message: 'Schedule version not found.', code: SCHEDULE_VERSION_NOT_FOUND });
      }
      // The version a run of Lägg ett första schema saved is not taken from under it. Said at once, and again under the year's lock, which a start and a *Fortsätt* hold.
      if (await versionHasRunningFirstSchedule(tx, versionId)) throw firstScheduleRunning();
      if ((await tx.firstScheduleRun.count({ where: { versionId } })) > 0) {
        await lockYearForRegeneration(tx, version.academicYearId, SCHEDULE_BUSY);
        if (await versionHasRunningFirstSchedule(tx, versionId)) throw firstScheduleRunning();
      }
      // Nor the one a handover saved, while it goes.
      if (await versionHasRunningHandover(tx, versionId)) throw teacherHandoverRunning();
      await tx.scheduleVersion.delete({ where: { id: versionId } });
      return { id: versionId };
    });
  }

  // ---------------------------------------------------------------------

  /**
   * The Ångra of Ta bort i mängd: the lessons `ids` put back from the version saved before they were removed, under their own ids and with every field the version
   * holds (exemptions, tray, owner, förläggning, band, the day it was made), as Kasta utkast puts published lessons back (draft-discard.ts, putLessonsBack), in the
   * caller's transaction. False, and nothing written, when the version does not mark every one of them removed (only the removal writes the mark). The halves cut
   * from a removed lesson, which the removal gave its band to (MasterLessonsService.remove), are its halves again; the calendar rows the removal left without a
   * lesson (a cancelled day, one that had begun, one with attendance) are its own again, so that the next publication lays no second row beside one.
   */
  async putBackInTransaction(
    tx: PrismaClient,
    version: { schoolId: string; academicYearId: string; lessons: Prisma.JsonValue },
    ids: readonly string[],
  ): Promise<boolean> {
    const held = Array.isArray(version.lessons) ? (version.lessons as unknown as VersionLesson[]) : [];
    const byId = new Map(held.flatMap((lesson) => (lesson.id ? [[lesson.id, lesson] as const] : [])));
    if (!ids.every((id) => byId.get(id)?.removed)) return false;
    const lessons = ids.map((id) => publishedOf(version.academicYearId, id, byId.get(id)!));
    await putLessonsBack(tx, { schoolId: version.schoolId, academicYearId: version.academicYearId, published: lessons });
    for (const id of ids) {
      const { rows, createdAt } = byId.get(id)!.removed!;
      await tx.masterLesson.update({ where: { id }, data: { createdAt: new Date(createdAt) }, select: { id: true } });
      // Only the rows that still stand without a lesson: those the removal took are gone, and Utkast's are linked again already (putLessonsBack).
      if (rows.length > 0) await tx.calendarLesson.updateMany({ where: { id: { in: rows }, masterLessonId: null }, data: { masterLessonId: id } });
    }
    const back = new Set(ids);
    for (const half of held) {
      if (!half.id || back.has(half.id) || !half.splitOfId || !back.has(half.splitOfId)) continue;
      await tx.masterLesson.updateMany({ where: { id: half.id, splitOfId: byId.get(half.splitOfId)!.splitOfId ?? null }, data: { splitOfId: half.splitOfId } });
    }
    return true;
  }

  /**
   * Snapshot the year inside a transaction the CALLER holds.
   *
   * Public for the writers that change the timetable wholesale and want the
   * safety copy to share their fate: the room optimisation takes one before it
   * moves anything, in its own transaction, so a refused apply leaves neither
   * a moved lesson nor a version describing a change that never happened. A
   * snapshot taken in a transaction of its own would survive the rollback and
   * list, under a name promising a room optimisation, a timetable identical to
   * the one in front of the school.
   *
   * The one copy of the snapshot rule — what a version holds, and how it is
   * spelled — so a second writer cannot store a version that restore() reads
   * differently.
   */
  async snapshotInTransaction(
    tx: PrismaClient,
    academicYearId: string,
    name: string,
    user: AuthenticatedUser,
    /** The lessons about to be removed (Ta bort i mängd), with the calendar rows each has: the version names them by their id and marks them `removed` (putBackInTransaction). */
    removing: ReadonlyMap<string, readonly string[]> = new Map(),
  ): Promise<ScheduleVersionSummary> {
    const year = await tx.academicYear.findUnique({
      where: { id: academicYearId },
      select: { id: true, schoolId: true },
    });
    if (!year) {
      throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
    }

    const lessons = await tx.masterLesson.findMany({
      where: { academicYearId },
      select: {
        id: true,
        splitOfId: true,
        subjectId: true,
        studentGroupId: true,
        teacherId: true,
        coTeacherId: true,
        roomId: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
        isLocked: true,
        isGenerated: true,
        fromPlacement: true,
        isParked: true,
        exemptFrom: true,
        recurrence: true,
        startDate: true,
        endDate: true,
        createdAt: true,
        extraGroups: { select: { studentGroupId: true } },
        participants: { select: { studentId: true } },
      },
    });

    // The band, for the lessons that are in one: a lesson cut from another that the version holds too, and the lesson it was cut from (see VersionLesson.id). A school with no cut lesson
    // has the blob it always had.
    const held = new Set(lessons.map((lesson) => lesson.id));
    const originalOf = (lesson: { splitOfId: string | null }): string | null => (typeof lesson.splitOfId === 'string' && held.has(lesson.splitOfId) ? lesson.splitOfId : null);
    const inBand = new Set<string>();
    for (const lesson of lessons) {
      const original = originalOf(lesson);
      if (original !== null) {
        inBand.add(lesson.id);
        inBand.add(original);
      }
    }
    // What the calendar has of the lessons on the tray (VersionLesson.calendarWeeks).
    const weeksOf = await trayWeeksOf(tx, lessons.filter((lesson) => lesson.isParked).map((lesson) => lesson.id));
    const snapshotLessons: VersionLesson[] = lessons.map((lesson) => ({
      ...(inBand.has(lesson.id) || removing.has(lesson.id) ? { id: lesson.id } : {}),
      ...(removing.has(lesson.id) ? { removed: { rows: [...removing.get(lesson.id)!], createdAt: lesson.createdAt.toISOString() } } : {}),
      ...(originalOf(lesson) !== null ? { splitOfId: originalOf(lesson) } : {}),
      subjectId: lesson.subjectId,
      studentGroupId: lesson.studentGroupId,
      teacherId: lesson.teacherId,
      coTeacherId: lesson.coTeacherId,
      roomId: lesson.roomId,
      dayOfWeek: lesson.dayOfWeek,
      startTime: toHHMM(lesson.startTime),
      endTime: toHHMM(lesson.endTime),
      isLocked: lesson.isLocked,
      isGenerated: lesson.isGenerated,
      // Only on a placed lesson, so a snapshot of a school with none is the
      // blob it always was.
      ...(lesson.fromPlacement ? { fromPlacement: true } : {}),
      isParked: lesson.isParked,
      ...(lesson.isParked ? { calendarWeeks: { lesson: lesson.id, weeks: weeksOf.get(lesson.id) ?? [] } } : {}),
      // Only on a lesson that has one (see VersionLesson.exemptFrom).
      ...(exemptionsOf(lesson.exemptFrom).length > 0 ? { exemptFrom: exemptionsOf(lesson.exemptFrom) } : {}),
      recurrence: lesson.recurrence,
      startDate: toDateStringOrNull(lesson.startDate),
      endDate: toDateStringOrNull(lesson.endDate),
      extraGroupIds: lesson.extraGroups.map((entry) => entry.studentGroupId),
      studentIds: lesson.participants.map((entry) => entry.studentId),
    }));

    const created = await tx.scheduleVersion.create({
      data: {
        schoolId: year.schoolId,
        academicYearId,
        name,
        createdById: user.userId ?? null,
        lessons: snapshotLessons as unknown as Prisma.InputJsonValue,
        lessonCount: snapshotLessons.length,
      },
      select: {
        id: true,
        academicYearId: true,
        name: true,
        lessonCount: true,
        createdAt: true,
      },
    });

    this.saidWhenCommitted(tx, `Schedule version saved [version=${created.id}, lessons=${created.lessonCount}]`);

    return { ...created, createdAt: created.createdAt.toISOString() };
  }
}

// ---------------------------------------------------------------------------

/**
 * The year's lessons (held FOR UPDATE since the restore began, replaceWithVersion) read as a restore compares them with a version: each in the shape of a
 * template, and by id as the table has them (the lock, the owner, the förläggning and the exemptions a template leaves out).
 */
async function readYearLessons(tx: PrismaClient, academicYearId: string) {
  const lessons = await tx.masterLesson.findMany({
    where: { academicYearId },
    select: {
      id: true,
      subjectId: true,
      studentGroupId: true,
      teacherId: true,
      coTeacherId: true,
      roomId: true,
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      isParked: true,
      recurrence: true,
      startDate: true,
      endDate: true,
      isLocked: true,
      isGenerated: true,
      fromPlacement: true,
      exemptFrom: true,
      splitOfId: true,
      trayRows: true,
      extraGroups: { select: { studentGroupId: true } },
      participants: { select: { studentId: true } },
    },
  });
  // The lessons a draft has noted rows of (tray-rows.ts): a restore in Direkt brings the calendar to what it says itself, and ends the notes.
  const noted = lessons.filter((lesson) => lesson.trayRows != null).length;
  const ownershipOf = new Map<string, LessonOwnership>(lessons.map((lesson) => [lesson.id, lesson]));
  const current = lessons.map((lesson) => ({
    id: lesson.id,
    splitOfId: lesson.splitOfId,
    subjectId: lesson.subjectId,
    studentGroupId: lesson.studentGroupId,
    teacherId: lesson.teacherId,
    coTeacherId: lesson.coTeacherId,
    roomId: lesson.roomId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: toHHMM(lesson.startTime),
    endTime: toHHMM(lesson.endTime),
    isParked: lesson.isParked,
    recurrence: lesson.recurrence,
    startDate: toDateStringOrNull(lesson.startDate),
    endDate: toDateStringOrNull(lesson.endDate),
    extraGroupIds: lesson.extraGroups.map((entry) => entry.studentGroupId),
    studentIds: lesson.participants.map((entry) => entry.studentId),
  }));
  return { ownershipOf, current, noted };
}

/**
 * What a lesson the version holds in another place takes from the version: the columns of its template (the place, the people, the weeks and the tray) that
 * differ from the lesson the draft has, and none of the others. lessonKey, which paired the two, holds the subject, the class, the other classes and the
 * named pupils equal, so there is nothing to write for them. The lock, the owner, the förläggning and the exemptions are ownershipChanges'.
 */
function placeChanges(current: TemplateFields, wanted: RestoreRow): Prisma.MasterLessonUncheckedUpdateInput {
  const next = templateOfRow(wanted);
  return {
    ...(current.teacherId !== next.teacherId ? { teacherId: next.teacherId } : {}),
    ...(current.coTeacherId !== next.coTeacherId ? { coTeacherId: next.coTeacherId } : {}),
    ...(current.roomId !== next.roomId ? { roomId: next.roomId } : {}),
    ...(current.dayOfWeek !== next.dayOfWeek ? { dayOfWeek: next.dayOfWeek } : {}),
    ...(current.startTime !== next.startTime ? { startTime: wanted.startTime } : {}),
    ...(current.endTime !== next.endTime ? { endTime: wanted.endTime } : {}),
    ...(current.isParked !== next.isParked ? { isParked: next.isParked } : {}),
    ...(current.recurrence !== next.recurrence ? { recurrence: next.recurrence } : {}),
    ...(current.startDate !== next.startDate ? { startDate: parseDateOrNull(next.startDate) } : {}),
    ...(current.endDate !== next.endDate ? { endDate: parseDateOrNull(next.endDate) } : {}),
  };
}

/** The rows a nested `create` of masterLessonData holds. */
const childrenOf = (nested: { create?: unknown } | undefined): unknown[] => (Array.isArray(nested?.create) ? nested.create : []);

/** One restored lesson as the table takes it. */
function masterLessonData(
  version: { schoolId: string; academicYearId: string },
  lesson: RestoreRow,
): Prisma.MasterLessonUncheckedCreateInput {
  return {
    schoolId: version.schoolId,
    academicYearId: version.academicYearId,
    subjectId: lesson.subjectId,
    studentGroupId: lesson.studentGroupId,
    teacherId: lesson.teacherId,
    coTeacherId: lesson.coTeacherId ?? null,
    roomId: lesson.roomId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: lesson.startTime,
    endTime: lesson.endTime,
    isLocked: lesson.isLocked,
    // See VersionLesson.isGenerated for why an absent key is false.
    isGenerated: lesson.isGenerated ?? false,
    // See VersionLesson.fromPlacement.
    fromPlacement: lesson.fromPlacement ?? false,
    // See VersionLesson.isParked for why an absent key is false.
    isParked: lesson.isParked ?? false,
    // See VersionLesson.exemptFrom: only the names the table knows (its CHECK), the way a row is written.
    ...(exemptionsOf(lesson.exemptFrom).length > 0 ? { exemptFrom: exemptionsOf(lesson.exemptFrom) } : {}),
    recurrence: lesson.recurrence ?? 'ALL_WEEKS',
    startDate: parseDateOrNull(lesson.startDate),
    endDate: parseDateOrNull(lesson.endDate),
    extraGroups: {
      create: (lesson.extraGroupIds ?? []).map((studentGroupId) => ({
        studentGroupId,
      })),
    },
    participants: {
      create: (lesson.studentIds ?? []).map((studentId) => ({
        studentId,
      })),
    },
  };
}

/** A lesson of a version as the restore reads it: every field checked, the two clocks parsed. */
function parsedRow(lesson: VersionLesson): RestoreRow {
  return { ...lesson, ...checkedFields(lesson), startTime: parseHHMM(lesson.startTime), endTime: parseHHMM(lesson.endTime) };
}

/**
 * Whether restoring the version would take published lessons off the calendar: asked before the reader confirms (schedule-version-check.service.ts), so that the question
 * can say what a restore that takes them does not give back. Direkt's question: Utkast leaves the calendar to the publication. With the restore's own pairing and tray
 * holds (restore-calendar.ts, tray-rows.ts) but not its joins and cuts of halves, which move rows and take none, and a lesson whose weeks or dates the version narrows
 * counts as one that loses rows. Reads only.
 */
export async function restoreTakesCalendarRows(
  tx: PrismaClient,
  version: { academicYearId: string; createdAt: Date; lessons: readonly VersionLesson[] },
  now: Date,
): Promise<boolean> {
  const rows = version.lessons.map(parsedRow);
  const { current } = await readYearLessons(tx, version.academicYearId);
  const restored = rows.map(templateOfRow);
  const pairing = pairTemplates(current, restored, rows.map((row) => row.calendarWeeks?.lesson));
  const currentOf = new Map(current.map((lesson) => [lesson.id, lesson]));
  const narrowed = pairing.from.flatMap((match, index) => (match !== null && !match.exact && narrows(currentOf.get(match.id)!, restored[index]!) ? [match.id] : []));
  const losing = [...pairing.replaced, ...narrowed];
  if (losing.length > 0) {
    const found = await tx.$queryRaw<Array<{ found: boolean }>>(Prisma.sql`
      SELECT EXISTS (SELECT 1 FROM "CalendarLessons" c WHERE c."masterLessonId" = ANY(${losing}::uuid[]) AND ${reconcilableRowsSql(now)}) AS "found"
    `);
    if (found?.[0]?.found === true) return true;
  }
  return trayWouldTakeAny(tx, trayHoldsOf(version, rows, restored, pairing), now);
}

/** Whether the version's lesson runs in fewer weeks than the year's: a later first day, an earlier last one, or odd or even weeks where it ran otherwise. */
function narrows(before: TemplateFields, after: TemplateFields): boolean {
  return (
    (after.startDate !== null && (before.startDate === null || after.startDate > before.startDate)) ||
    (after.endDate !== null && (before.endDate === null || after.endDate < before.endDate)) ||
    (after.recurrence !== 'ALL_WEEKS' && after.recurrence !== before.recurrence)
  );
}

/** How many of these lessons stand on the board with no row ahead in the calendar, in a year that has been published. */
async function unlaidOf(tx: PrismaClient, academicYearId: string, ids: readonly string[], now: Date): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await tx.$queryRaw<Array<{ count: number }>>(Prisma.sql`
    SELECT count(*)::int AS "count" FROM "MasterLessons" m
     WHERE m."id" = ANY(${ids}::uuid[]) AND NOT m."isParked"
       AND (m."endDate" IS NULL OR m."endDate" >= ${now.toISOString().slice(0, 10)}::date)
       AND NOT EXISTS (SELECT 1 FROM "CalendarLessons" c WHERE c."masterLessonId" = m."id" AND c."startsAt" > ${now}::timestamptz)
       AND EXISTS (SELECT 1 FROM "TimetablePublications" p WHERE p."academicYearId" = ${academicYearId}::uuid AND p."outcome" = 'PUBLISHED')
  `);
  return rows?.[0]?.count ?? 0;
}

/** What each lesson the version has on the tray, and that the year has still, may keep of its calendar (tray-rows.ts). */
function trayHoldsOf(
  version: { createdAt: Date },
  rows: ReadonlyArray<RestoreRow>,
  restored: ReadonlyArray<TemplateFields>,
  pairing: TemplatePairing,
): TrayHold[] {
  return pairing.from.flatMap((match, index) => {
    if (match === null || !restored[index]!.isParked) return [];
    const recorded = rows[index]!.calendarWeeks;
    return [{ id: match.id, keeps: recorded ? { weeks: recorded.weeks } : { until: version.createdAt.toISOString() } }];
  });
}

/** A lesson of the version with the band it was saved with, for the cut (restore-halves.ts): its template, its id in the year it was saved from and the lesson it was cut from. */
function bandOfRow(lesson: RestoreRow, template: TemplateFields): VersionTemplate {
  return { ...template, versionId: lesson.id ?? null, splitOfVersionId: lesson.splitOfId ?? null };
}

/** A restored lesson as restore-calendar.ts compares it with a lesson the year holds: absent keys read the way the restore reads them. */
function templateOfRow(lesson: RestoreRow): TemplateFields {
  return {
    subjectId: lesson.subjectId,
    studentGroupId: lesson.studentGroupId,
    teacherId: lesson.teacherId,
    coTeacherId: lesson.coTeacherId ?? null,
    roomId: lesson.roomId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: toHHMM(lesson.startTime),
    endTime: toHHMM(lesson.endTime),
    isParked: lesson.isParked ?? false,
    recurrence: lesson.recurrence ?? 'ALL_WEEKS',
    startDate: toDateStringOrNull(parseDateOrNull(lesson.startDate)),
    endDate: toDateStringOrNull(parseDateOrNull(lesson.endDate)),
    extraGroupIds: lesson.extraGroupIds ?? [],
    studentIds: lesson.studentIds ?? [],
  };
}

function toHHMM(time: Date): string {
  const h = time.getUTCHours().toString().padStart(2, '0');
  const m = time.getUTCMinutes().toString().padStart(2, '0');
  return `${h}:${m}`;
}

/**
 * `HH:MM` back to the epoch-day Date a `@db.Time` column takes — strictly.
 *
 * Only snapshot() writes these strings, always through toHHMM, so anything
 * else means the blob was damaged, and a restore runs no clash check that
 * could catch a lesson landing somewhere it was never put. The split(':') this
 * replaces read "24:00" and "" as midnight without a word. Not
 * parseTimeString: that one takes request input, seconds and "99:99" included.
 */
function parseHHMM(value: string): Date {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) {
    throw new BadRequestException({
      message: `Version snapshot contains an invalid time: "${value}".`,
      code: VERSION_SNAPSHOT_INVALID,
    });
  }
  const d = new Date(0);
  d.setUTCHours(Number(match[1]), Number(match[2]), 0, 0);
  return d;
}

/**
 * The fields of a snapshot row the times do not cover, checked before the wipe for the same reason (g630 L-3): the weekday, the weeks and the lock go into the mass statement as
 * `int[]`, `text[]::"LessonRecurrence"` and `boolean[]`, so a damaged value was a 500 from Postgres (22P02, or a CHECK) after the statement had begun, and a lock that was text
 * ("yes") was cast to true without a word. `snapshot()` writes a weekday of 1 to 7, one of the three recurrences (or none, in a snapshot from before the field) and a boolean.
 */
function checkedFields(lesson: VersionLesson): Record<string, never> {
  if (!Number.isInteger(lesson.dayOfWeek) || lesson.dayOfWeek < 1 || lesson.dayOfWeek > 7) {
    throw new BadRequestException({ message: `Version snapshot contains an invalid weekday: "${String(lesson.dayOfWeek)}".`, code: VERSION_SNAPSHOT_INVALID });
  }
  if (lesson.recurrence !== undefined && !SNAPSHOT_RECURRENCES.includes(lesson.recurrence)) {
    throw new BadRequestException({ message: `Version snapshot contains an invalid recurrence: "${String(lesson.recurrence)}".`, code: VERSION_SNAPSHOT_INVALID });
  }
  if (typeof lesson.isLocked !== 'boolean') {
    throw new BadRequestException({ message: `Version snapshot contains an invalid lock: "${String(lesson.isLocked)}".`, code: VERSION_SNAPSHOT_INVALID });
  }
  return {};
}

const SNAPSHOT_RECURRENCES: readonly string[] = ['ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'];

function toDateStringOrNull(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

/**
 * `YYYY-MM-DD` back to the midnight-UTC value a `@db.Date` column holds.
 *
 * The slice keeps a full ISO timestamp readable too: the blob is the only
 * copy of a snapshot, so restoring must not turn on how a date was spelled.
 */
function parseDateOrNull(value: string | null | undefined): Date | null {
  if (!value) return null;
  return new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
}

/** A version's lesson as the writers of lessons under their own ids take it (draft-discard.ts, putLessonsBack). */
function publishedOf(academicYearId: string, id: string, lesson: VersionLesson): LessonAsHeld {
  return {
    id,
    academicYearId,
    subjectId: lesson.subjectId,
    studentGroupId: lesson.studentGroupId,
    teacherId: lesson.teacherId,
    coTeacherId: lesson.coTeacherId ?? null,
    roomId: lesson.roomId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: parseHHMM(lesson.startTime),
    endTime: parseHHMM(lesson.endTime),
    recurrence: lesson.recurrence ?? 'ALL_WEEKS',
    startDate: lesson.startDate ? new Date(`${lesson.startDate}T00:00:00.000Z`) : null,
    endDate: lesson.endDate ? new Date(`${lesson.endDate}T00:00:00.000Z`) : null,
    isParked: lesson.isParked ?? false,
    isLocked: lesson.isLocked,
    isGenerated: lesson.isGenerated ?? false,
    fromPlacement: lesson.fromPlacement ?? false,
    exemptFrom: lesson.exemptFrom ?? [],
    splitOfId: lesson.splitOfId ?? null,
    extraGroups: (lesson.extraGroupIds ?? []).map((studentGroupId) => ({ studentGroupId })),
    participants: (lesson.studentIds ?? []).map((studentId) => ({ studentId })),
  };
}
