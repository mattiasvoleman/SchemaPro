import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { LessonRecurrence, PrismaClient } from '@prisma/client';
import type { LessonWarning, UpdateMasterLessonResult } from './master-lessons.service';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { couldHaveMadeRoom, ringOf } from './mass-edit-plan';
import { outOfTime } from '../common/bulk';
import { requireSchoolId } from '../common/utils/request-context';
import { isWriteConflict, rawKeyRefusal, writeConflict } from '../common/utils/prisma-errors';
import { safeParams } from '../common/utils/safe-params';
import { PrismaService } from '../database/prisma.service';
import { KEY_PLAN_ROWS, renewKeyPlansForRemoval, ROWS_PER_LESSON } from '../database/plan-hygiene';
import { lockYearForRegeneration, scheduleBusyUnnamed } from '../optimization/regeneration-lock';
import { lessonExclusionOf } from './lesson-exclusion';
import { DIRECT_REACH_UNANSWERED } from '../publication/direct-reach';
import { enterGrundschemaWrite, isLockTimeout } from '../publication/publish-mode';
import { followersOfCards, holdRowsOfLessons } from './hold-lesson-rows';
import { parkedRowsMet, type ParkedRowsWarning } from '../publication/parked-clashes';
import { parseTimeString } from '../common/utils/time';
import { beginReadMemo } from './read-memo';
import { ConflictReads } from './conflict-reads';
import { capKindOf, capOfKind, isLockOnly, MASS_DELETE_CAP, MASS_EDIT_CAP_WORDS, MASS_EDIT_MAX_LOCK_ITEMS, MASS_EDIT_MAX_LOCK_UNITS, tooManyLessonsSentence, type MassDeleteDto, type MassEditCardDto, type MassEditDto, MASS_EDIT_FROM_CAP, MASS_EDIT_FROM_CO_CAP, changesTeacherOnly, type MassEditItemDto, type MassEditOnClash, type MassEditPatchDto, type MassRestoreDto } from './dto/mass-edit.dto';
import { BLOCK_SPLIT, readLessonBlock, sameSlot, type BlockSlot } from './block-lessons';
import { forgetWrittenLessons, markAsQuestion, readsOfTransaction, readStandingDays } from './lunch-break-reads';
import { DAY_CAP_PASSED, dayCapBrought, dayCapOf, readCapDays, type DayRuleWarning } from './day-rules-judge';
import { frameRowsOf, LUNCH_BREAK_TAKEN, lunchLackingOnBoard, lunchTakenBy, lunchWorldOf, type LunchWarning } from './lesson-judge';
import { widestCorridor } from '../swaps/changeover';
import type { SwapSlot } from '../swaps/swap-types';
import { rastBeforeWarnings } from '../swaps/week-rules-of-a-write';
import { changedSince, LESSON_CHANGED, lessonChanged } from './lesson-expectation';
import { exemptionsOf, type ExemptableRule } from './lesson-exemption';
import { BLOCK_CARD_STALE, LESSON_IS_PLACED, MasterLessonsService, NOT_A_BLOCK_CARD, type LessonWriteOptions, type MasterLessonResult, type MoveBlockCardResult } from './master-lessons.service';
import { MASTER_LESSON_REFUSED } from './lesson-refusal';
import { orderOf, writeUntilStill, type Attempt, type PlannedItem } from './mass-edit-plan';
import { requireVersionName } from './schedule-version-name';
import { ScheduleVersionsService } from './schedule-versions.service';
import { LessonSplitService, SPLIT_BLOCK, SPLIT_PARKED } from './lesson-split.service';
import { MASS_EDIT_TOO_MANY, MASS_LOCK_TOO_LARGE, REQUEST_NOT_VALID } from '../common/problems';

/*
 * E5b, FLERA PÅ EN GÅNG: A CHANGE OF MANY LESSONS IN ONE TRANSACTION.
 *
 * `POST /api/v1/master-lessons/bulk`. The body is a list of lessons, each with what it is changed to (the fields of a hand edit's PATCH, restricted to those that a
 * selection is changed in together and that an undo can put back), and what to do with the lessons that cannot go. The request is one transaction:
 *
 *   1. the year's lock, as the other writers of many lessons take it (EXCLUSIVE, 5 s, 409 SCHEDULE_BUSY), so that two mass edits and a Generera queue and none reads the
 *      timetable the other is half way through (a dry run takes the hand edit's own share: it writes nothing that stays). It is held for AT MOST 15 s, which is what
 *      Generera waits for it (5 s) and ten more (MASS_EDIT_MAX_HOLD_MS): a Generera that has solved for minutes and meets the lock at the end of its run is failed whole
 *      after its 5 s, and the lock of a mass edit is the longest of them when it is not bounded. The bound is the transaction's time, and Prisma does not cut a statement that
 *      is waiting for a row somebody else holds: that wait (5 s at most, the transaction's lock_timeout) can run past it (measured, g544), so the lock is held 15 s and, then, that;
 *   2. a safety version, before the first write, in this transaction (a refused change leaves no version describing a change that never happened);
 *   3. each lesson written through the hand edit's own write (MasterLessonsService.updateIn): judged with the lessons before it in the transaction, locked when it
 *      moves, logged, announced, and its published lessons moved and asked about in Direkt, exactly as a PATCH of one lesson does it. The order is made
 *      (mass-edit-plan.ts), a lesson the judge refuses is rolled back to its savepoint and left as it was, and what is refused is tried again once more when something
 *      went through after it;
 *   4. the answer: how many went, how many did not and why, and the same request backwards.
 *
 * WHAT HAPPENS TO THE LESSONS THAT CANNOT GO is the caller's choice and is made with the numbers in front of it: `CANCEL` (the default) writes nothing and answers 409
 * MASS_EDIT_HAS_CLASHES with the two numbers; `PARK` writes what goes and sets the rest aside on the tray, which is how Skola24 keeps the timetable valid, with the
 * message before and not after; `KEEP` writes what goes and leaves the rest as it is (a change of room or teacher does not want the lesson off the timetable). A lesson that waits
 * for the place of one that is left is refused with it, and is never written over it: the judge is asked with the lesson that stays standing where it stands.
 *
 * THE WRITE IS HELD TO THE ANSWER (g553): `expectedClashing` is the lessons the question said clash. With `PARK` or `KEEP`, a lesson that clashes now and is not among them is a lesson
 * the question said goes, and nothing is written (409 MASS_EDIT_ANSWER_CHANGED, with the new numbers and the names); a number would not do, for the right number can be the wrong lessons.
 * A lesson of the list that goes now is written, and said (`noLongerClashing`). With `PARK` the question also said which of them it sets aside (`expectedParked`: not a ring, not a card, not a lesson that is on the tray): a lesson
 * that would be set aside now and is not among them is a lesson the question said stays, and nothing is written (the same 409; a colleague's change can dissolve a ring or make a card one lesson, g563).
 * `dryRun` asks the question and writes nothing that stays: it is THE SAME CODE, run in the same transaction and rolled back, so the
 * "20 go, 2 clash" it answers is what the same request does when it is sent (the state in between can change, and a lesson that has changed is refused as STALE).
 *
 * A BLOCK'S CARD IS MOVED AS A CARD (g535 L-7). The lessons of a parallel block that stand together in one slot are a card, and a hand edit moves them as one (`moveBlockCard`:
 * judged together, the block locked whole, the block on the same times taken along). A selection that holds a whole card and changes its lessons in time alike (the day,
 * the clock: nothing else) moves it so, in this transaction, and the answer says `card` for each of its lessons; a card that is not whole in the selection is moved lesson
 * by lesson as a hand edit moves one lesson of it, and is split as it is there (BLOCK_SPLIT is in the answer). The undo of a card is its lessons' own patches and, on the first,
 * what a card's undo says (`card`: `follow`, `leave`, `unlock`). A card is not set aside by `PARK`: its lessons would leave the block one by one.
 *
 * The block on a card's times (a term split's other half) is taken along as the card route takes it; when that block's lessons are named in the selection too the card takes
 * nothing (`follow: []`) and each half is moved as the selection says (g545).
 *
 * THE QUESTION IN DIREKT (P5) is asked by the hand edit's write, after the first lesson that reaches published lessons, and its 409 ends the request whole: the page asks
 * and sends it again. A dry run answers as if it had been asked (it writes nothing that stays, so nobody is reached).
 */

/** The code of a mass edit that was told to cancel and has lessons that cannot go: nothing was written, and the two numbers say how many each. */
export const MASS_EDIT_HAS_CLASHES = 'MASS_EDIT_HAS_CLASHES';
/** The code of a mass edit whose transaction ran out of its time: nothing was written and no version was kept. */
export const MASS_EDIT_TIMED_OUT = 'MASS_EDIT_TIMED_OUT';
/** The code of a mass edit with a lesson that is gone: somebody has taken a marked lesson away, and nothing was written (g563 L-4). */
export const MASS_EDIT_LESSON_GONE = 'MASS_EDIT_LESSON_GONE';
/** The code of a write whose question no longer holds: a lesson that the question said goes clashes now, so nothing was written and the page asks again. */
export const MASS_EDIT_ANSWER_CHANGED = 'MASS_EDIT_ANSWER_CHANGED';

/**
 * HOW LONG A MASS EDIT MAY HOLD THE YEAR'S LOCK (g535 L-5). A write holds it EXCLUSIVE for the whole transaction, and a question holds the hand edit's share, which an exclusive
 * waiter queues behind: for as long as the request runs, Generera's save (which waits for the lock 5 s, regeneration-lock.ts, and then fails the whole run: the administrator
 * runs it again) and every hand edit of the year meet 409 SCHEDULE_BUSY. So the request is given what Generera waits and ten seconds more, whatever the number of lessons, and
 * a request that needs longer is a 409 MASS_EDIT_TIMED_OUT with nothing written, whose sentence asks for fewer lessons at a time.
 *
 * What fits is the statements it sends times the round trip to the database, plus its own computing: the round trip to the production database is measured, 17.2 ms (median, p90 17.5; the API's own
 * log, #569), and the caps of a kind (MASS_EDIT_CAPS) are counted at 20 ms and a budget of 13.5 s, which leaves 1.5 s to the 15 (mass-edit.dto.ts says the measure, in the heavy school).
 */
export const GENERERA_WAITS_FOR_THE_YEAR_MS = 5_000;
export const MASS_EDIT_MAX_HOLD_MS = GENERERA_WAITS_FOR_THE_YEAR_MS + 10_000;
export const massEditTimeoutMs = (): number => MASS_EDIT_MAX_HOLD_MS;

/** The sentence a lesson that is in a ring is told after the judge's own: why it was refused is a ring, and what to do about it (g535 L-6). */
export const MASS_EDIT_RING_SENTENCE =
  'Lektionerna väntar på varandra: var och en tar något som en annan av dem har. En ring går inte som en ändring i taget. Byt plats (för tider) eller Parkering i två steg (för lärare och salar) gör det.';

export type MassEditStatus = 'APPLIED' | 'PARKED' | 'REFUSED';

export interface MassEditLessonOutcome {
  lessonId: string;
  status: MassEditStatus;
  /** What the lesson was refused for: the hand edit's own codes (`MASTER_LESSON_REFUSED`, `LESSON_IS_PLACED`) or `LESSON_CHANGED` (somebody wrote it after the page read it). */
  code?: string;
  /** The judge's sentence, as a PATCH of the lesson alone would have said it. */
  message?: string;
  /** The rules the judge named, as `reasons` of the problem do (`TEACHER`, `ROOM`, `FRAME` …). */
  reasons?: string[];
  /** The refusal's own `params`, as the problem of a PATCH alone carries them: what a client writes the sentence of the code from in its reader's language. */
  params?: Record<string, string | number>;
  /**
   * What a PATCH of the lesson alone says beside the saved lesson, said only when there is something: the staffing policy's WARN (STAFF_TEACHER_NOT_QUALIFIED), the
   * ämnesfördelning, the teachers' days and weeks, the walks between sites, a parallel block split (BLOCK_SPLIT), an exemption ended (EXEMPTION_ENDED) and a room the generator would not put the lesson in (ROOM_KIND_MISMATCH, ROOM_TOO_SMALL, ROOM_YEARS_NOT_ALLOWED, ROOM_LOCKED_BY_RULE: what the rooms ask is read once for the request, `beginReadMemo`, see MASS_EDIT_CAPS). A mass edit
   * writes through the same write and says the same things; a selection is where they matter most.
   */
  warnings?: LessonWarning[];
  /** The server locked the lesson because it was moved (a lock the request asked for is not said). */
  lockedByMove?: true;
  /**
   * The lesson is refused because it waits for a lesson that waits for it (A takes B's teacher and B takes A's; A moves into B's place and B into A's): no order of the
   * writes lets one of them through, and `message` says so after the judge's sentence. A lesson in a ring is not set aside by `PARK`: it clashes with the others of the ring and
   * with nothing that is in the way of the change as a whole.
   */
  ring?: true;
  /** The lesson was moved as a part of a block's card (g535 L-7): judged with the card's other lessons, and the block locked whole. */
  card?: true;
  /** A card: the lessons its move locked, the block's other cards among them (the first lesson of the card says it, once). The undo takes the lock off them. */
  lockedLessonIds?: string[];
  /** A card: the lessons of the block on the same times that moved with it (the first lesson of the card says it, once). */
  followedLessonIds?: string[];
}

export interface MassEditUndoItem {
  lessonId: string;
  patch: MassEditPatchDto;
  /** Put together with this lesson again once the patch is written: the undo of a change from a week. */
  mergeInto?: string;
  /** What the undo of a block card's move says besides the lessons' patches (on the first lesson of the card). */
  card?: MassEditCardDto;
}

export interface MassEditResult {
  /** The request was a question: nothing was written (and nothing was kept of what it tried). */
  dryRun: boolean;
  onClash: MassEditOnClash;
  /** The safety version, or null when nothing was written. */
  versionId: string | null;
  /** How many lessons the change went through for. */
  going: number;
  /** How many it did not: refused, and (with PARK) set aside. */
  clashing: number;
  /** How many of those were set aside on the tray. */
  parked: number;
  /** How many people (pupils and guardians) were told, once each, of the lessons whose published lessons moved or went. */
  told: number;
  /** Said only when the request carried `expectedClashing`: the lessons of it that went (or needed no setting aside) this time. They are written, and the page says that it was fewer than the question. */
  noLongerClashing?: string[];
  /** One row for each lesson of the request, in the order the request gave them. */
  lessons: MassEditLessonOutcome[];
  /** The request that puts it back: send it as the items of a new mass edit. Empty for a dry run. */
  undo: MassEditUndoItem[];
}

/** The Ångra of a removal that is refused: nothing was written, and the sentence says where the lessons are. */
export const RESTORE_ALREADY_BACK = 'RESTORE_ALREADY_BACK';
export const RESTORE_VERSION_OUTDATED = 'RESTORE_VERSION_OUTDATED';
export const RESTORE_SLOT_TAKEN = 'RESTORE_SLOT_TAKEN';
export const RESTORE_REFERENCE_GONE = 'RESTORE_REFERENCE_GONE';
export const RESTORE_VERSION_GONE = 'RESTORE_VERSION_GONE';
const restoreRefused = (code: string, message: string): ConflictException => new ConflictException({ message, code, params: {} });

/** What a removal of many answers. */
export interface MassDeleteResult {
  deleted: number;
  /** The published lessons that had not begun, taken out of the calendar with their masters (0 in Utkast). */
  removedCalendarLessons: number;
  /** The version saved before the first removal. */
  versionId: string;
}

/**
 * A marked lesson is not there (g563 L-4): a colleague has deleted it, or it was the part of a change from a week that has been undone since (g685 F4). Said with a code and the ids, which the page
 * names from its own selection (the row is gone, and so is its name).
 */
function lessonsGone(ids: readonly string[], found: ReadonlyArray<{ id: string }>): NotFoundException {
  const here = new Set(found.map((row) => row.id));
  const gone = ids.filter((id) => !here.has(id));
  return new NotFoundException({
    message: `${gone.length === 1 ? 'En av lektionerna' : `${gone.length} av lektionerna`} finns inte längre: ${gone.length === 1 ? 'den' : 'de'} har tagits bort, eller så är en ändring från en vecka redan ångrad. Ingenting ändrades. Markera lektionerna igen.`,
    code: MASS_EDIT_LESSON_GONE,
    params: { count: gone.length, lessonIds: gone.slice(0, 5).join(',') },
  });
}

/** What a refused lesson carries out of the loop. */
interface Refusal {
  code: string;
  message: string;
  reasons: string[];
  /** The flat `params` of the refusal, when it sends any. */
  params?: Record<string, string | number>;
  /** The lessons a card's undo is refused for (BLOCK_CARD_STALE: the lessons of the block that have been set aside), comma-joined as the refusal says them (g553). */
  missing?: string;
}

/** A rolled-back run that answers: a dry run, and a request that wrote nothing. Thrown inside the transaction, so that it is rolled back, and caught outside it. */
class RolledBackWithResult {
  constructor(readonly result: MassEditResult) {}
}

interface Row {
  id: string;
  academicYearId: string;
  studentGroupId: string;
  subjectId: string;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  exemptFrom: string[];
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  roomId: string | null;
  teacherId: string | null;
  coTeacherId: string | null;
  isLocked: boolean;
  isParked: boolean;
}

/** The room and the teachers a lesson holds, and the ones its patch would have it hold (mass-edit-plan.ts: a lesson waits for the one that lets go of what it takes). */
function holdsOf(row: Row, patch: MassEditPatchDto): NonNullable<PlannedItem['holds']> {
  const of = (room: string | null, teacher: string | null, coTeacher: string | null): string[] => [
    ...(room === null ? [] : [`room:${room}`]),
    ...[teacher, coTeacher].flatMap((id) => (id === null ? [] : [`teacher:${id}`])),
  ];
  // The class is in both lists: it is what the lesson is held against wherever it stands, and a key in both is never taken (the order does not change).
  const group = `group:${row.studentGroupId}`;
  return {
    from: [...of(row.roomId, row.teacherId, row.coTeacherId), group],
    to: [...of(patch.roomId !== undefined ? patch.roomId : row.roomId, patch.teacherId !== undefined ? patch.teacherId : row.teacherId, patch.coTeacherId !== undefined ? patch.coTeacherId : row.coTeacherId), group],
  };
}

const hhmm = (time: Date): string => time.toISOString().slice(11, 16);
const minutes = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const clockOf = (total: number): string => `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
const DAY_NAMES = ['måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag', 'söndag'] as const;
const minutesOfClock = (clock: string): number => {
  const parsed = parseTimeString(clock);
  return parsed.getUTCHours() * 60 + parsed.getUTCMinutes();
};

/** The fields a mass edit changes and its undo puts back. */
const RESTORED = ['dayOfWeek', 'startTime', 'endTime', 'roomId', 'teacherId', 'coTeacherId', 'isLocked', 'isParked'] as const;
type Restored = (typeof RESTORED)[number];

/**
 * What the undo of a parking says besides `isParked: false`: where the lesson stood, its room and its lock. Lifting a lesson off the tray is a placement judged against the day and
 * the time sent with it, and a lift that says nothing of the lock is a move by hand, which locks the lesson (master-lessons.service.ts, `locksByMove`): the undo says the lock the
 * lesson held, and it is the lock the lesson holds that is waited for (`expected`), so that a lock a colleague has set or taken off since is not written over (g553).
 */
const PUT_BACK = ['dayOfWeek', 'startTime', 'endTime', 'roomId', 'isLocked'] as const satisfies readonly Restored[];

/** The values of the restored fields as a row holds them, in the forms the request takes. */
function valuesOf(source: Row | MasterLessonResult): Record<Restored, unknown> {
  const time = (value: Date | string): string => (typeof value === 'string' ? value.slice(0, 5) : hhmm(value));
  return {
    dayOfWeek: source.dayOfWeek,
    startTime: time(source.startTime),
    endTime: time(source.endTime),
    roomId: source.roomId,
    teacherId: source.teacherId,
    coTeacherId: source.coTeacherId,
    isLocked: source.isLocked,
    isParked: source.isParked,
  };
}

/** The most lessons a request of these patches may hold: the cap of its dearest kind (MASS_EDIT_CAPS), or the lock's when it changes nothing but the lock. What `MASS_EDIT_TOO_MANY` says as `max`. */
function capOfItems(items: ReadonlyArray<{ patch: object }>): number {
  const judged = items.map((item) => capKindOf(item.patch)).filter((kind): kind is Exclude<typeof kind, 'lock'> => kind !== 'lock');
  return judged.length === 0 ? MASS_EDIT_MAX_LOCK_ITEMS : Math.min(...judged.map(capOfKind));
}

/** The refusal a hand edit's write answers a lesson with, or null for any other error (which ends the request). */
function refusalOf(error: unknown): Refusal | null {
  if (!(error instanceof HttpException)) return null;
  const body = error.getResponse() as { code?: unknown; message?: unknown; params?: { reasons?: unknown; reason?: unknown; lessonIds?: unknown } };
  const code = body.code;
  // A card that does not stand together any more, or is not one (g535 L-7), is said for its lessons as the others' refusals are; the 400 is the card move's own for lessons
  // that are not one block's card, which the selection's own look for a card should not let through, and is a refusal and not the end of the request when it does.
  const refusing = error.getStatus() === 409 ? [MASTER_LESSON_REFUSED, LESSON_IS_PLACED, LESSON_CHANGED, BLOCK_CARD_STALE, SPLIT_PARKED, SPLIT_BLOCK] : error.getStatus() === 400 ? [NOT_A_BLOCK_CARD, 'SPLIT_NOTHING_FROM'] : [];
  // A cut that has nothing from the week, and a merge that cannot be made, are that lesson's no (a change from a week and its undo, E6-4).
  if (typeof code !== 'string' || !(refusing.includes(code) || (error.getStatus() === 409 && code.startsWith('MERGE_')))) return null;
  const reasons = typeof body.params?.reasons === 'string' ? body.params.reasons : typeof body.params?.reason === 'string' ? body.params.reason : '';
  const missing = code === BLOCK_CARD_STALE && typeof body.params?.lessonIds === 'string' && body.params.lessonIds !== '' ? body.params.lessonIds : undefined;
  const params = safeParams(body.params);
  return { code, message: typeof body.message === 'string' ? body.message : '', reasons: reasons === '' ? [] : reasons.split(','), ...(params ? { params } : {}), ...(missing ? { missing } : {}) };
}

/**
 * The sentence for a class that gets no lunch break ends "…, också med Lägg ändå": Lägg ändå is the hand edit's own answer to a refusal, and a lock has none to give (it is no
 * lesson put where it was not, and the dialog of a lock offers nothing of the kind), so a request that changes the lock alone is told the rest of the sentence (g563 L-8).
 */
export const withoutLayAnyway = (message: string): string => message.replace(/, också med Lägg ändå(\.?)$/, '$1');

/** The fields of a patch that change a lesson (`propagate` and `expected` say how, and what the page saw: a patch of those alone changes nothing). */
const CHANGES = ['dayOfWeek', 'startTime', 'endTime', 'roomId', 'teacherId', 'coTeacherId', 'isLocked', 'isParked', 'exempt'] as const;
/** The fields where `null` says something: no room, no teacher, no co-teacher. On any other field `null` names no change (the validator lets it through as an optional field: g563 L-5). */
const CLEARABLE = new Set<string>(['roomId', 'teacherId', 'coTeacherId']);
const changesSomething = (patch: MassEditPatchDto): boolean => CHANGES.some((field) => patch[field] !== undefined && (patch[field] !== null || CLEARABLE.has(field)));

/** Whether a lesson stands as the patch says already, in every field it names: an undo that is sent twice finds its lessons put back (g563 L-1). */
function standsAsAsked(row: Row, patch: MassEditPatchDto): boolean {
  if (patch.dayOfWeek != null && patch.dayOfWeek !== row.dayOfWeek) return false;
  if (patch.startTime != null && minutesOfClock(patch.startTime) !== minutes(row.startTime)) return false;
  if (patch.endTime != null && minutesOfClock(patch.endTime) !== minutes(row.endTime)) return false;
  if (patch.roomId !== undefined && patch.roomId !== row.roomId) return false;
  if (patch.teacherId !== undefined && patch.teacherId !== row.teacherId) return false;
  if (patch.coTeacherId !== undefined && patch.coTeacherId !== row.coTeacherId) return false;
  if (patch.isLocked != null && patch.isLocked !== row.isLocked) return false;
  if (patch.isParked != null && patch.isParked !== row.isParked) return false;
  if (patch.exempt !== undefined) {
    const held = exemptionsOf(row.exemptFrom);
    if (patch.exempt.length !== held.length || patch.exempt.some((rule) => !held.includes(rule))) return false;
  }
  return true;
}

/** Whether the change puts the lesson's hours where it did not have them (a new day or time, a lesson lifted off the tray, two parts put together): only such a change can take a class its break. */
function takesHours(row: Row, item: { patch: MassEditPatchDto; mergeInto?: string }): boolean {
  const { patch } = item;
  if (patch.isParked === true) return false;
  if (row.isParked) return patch.isParked === false;
  return (
    item.mergeInto !== undefined ||
    (patch.dayOfWeek != null && patch.dayOfWeek !== row.dayOfWeek) ||
    (patch.startTime != null && minutesOfClock(patch.startTime) !== minutes(row.startTime)) ||
    (patch.endTime != null && minutesOfClock(patch.endTime) !== minutes(row.endTime))
  );
}

/**
 * The refusal of a card's undo whose block has lost a lesson since the move: the lock the move put on is not all that can be taken off, for a lesson of the block has been set aside
 * (g545 L-6). The card is not whole any more, and the sentence says which lesson is missing and what to do. The code is the card's own (BLOCK_CARD_STALE: it does not stand as it was read),
 * with the lesson ids in `params.lessonIds`, which the 409 of a request told to cancel carries on as `missingLessonIds`; it is a refusal of this card and not an end of the request, so `PARK` does not set it aside (a card never is) and `CANCEL` says it in its 409.
 */
function cardNotWhole(missing: ReadonlyArray<{ id: string; label: string }>): ConflictException {
  const names = missing.map((lesson) => lesson.label).join(', ');
  return new ConflictException({
    message: `Blockets kort är inte längre helt: ${names} ${missing.length === 1 ? 'är ställd undan' : 'är ställda undan'} sedan flytten, så flytten går inte att ångra som ett kort. Lägg tillbaka ${missing.length === 1 ? 'lektionen' : 'lektionerna'} från Parkering och ångra igen.`,
    code: BLOCK_CARD_STALE,
    params: { lessonIds: missing.map((lesson) => lesson.id).slice(0, 5).join(',') },
  });
}

const isDirectReachQuestion = (error: unknown): boolean =>
  error instanceof HttpException && error.getStatus() === 409 && (error.getResponse() as { code?: unknown }).code === DIRECT_REACH_UNANSWERED;

/** What a card found in a selection is: the block, its lessons in the order of the request (the first stands for it) and what says how it is undone. */
interface CardInfo {
  blockId: string;
  members: string[];
  patches: MassEditPatchDto[];
  extras: MassEditCardDto | undefined;
  /**
   * The lessons of the block on this block's times (a term split's other half) are named in the selection too, and are moved as it says: the card takes nothing along (`follow: []`).
   * Left to take them, the card of the one half carries the other to its place and the half written last carries it back, so two halves sent to two places end together at one of them
   * and the answer says both went where they were asked.
   */
  followNamed: boolean;
}

/** A lesson of the selection as the loop writes it: with its patch, and when it is the first of a card, the card (which the others of it are written with). */
type Item = PlannedItem & { patch: MassEditPatchDto; card?: CardInfo; mergeInto?: string };

/** What a card's write answers: the move, and the lessons the undo's unlock took the lock off. */
interface CardWrite {
  moved: MoveBlockCardResult;
  unlocked: string[];
}

/** A change from a week: what the part from the week answered, and the lesson it was cut from (absent when nothing stood before the week, and the lesson is the part). */
type CutWrite = UpdateMasterLessonResult & { cutFrom?: string };

/** What one try writes: a lesson's own answer, a card's, or nothing when a question was thrown after the write (a dry run keeps it). */
type Written = CutWrite | CardWrite | null;

const membersOf = (item: Item): string[] => item.card?.members ?? [item.lessonId];

/** The fields of a patch that a card's move can carry: the day and the clock, and how and what the page saw (the card move writes nothing else, and locks the block as it does). */
const CARD_FIELDS = new Set(['dayOfWeek', 'startTime', 'endTime', 'propagate', 'expected']);
const onlyTime = (patch: MassEditPatchDto): boolean => Object.entries(patch).every(([field, value]) => value === undefined || CARD_FIELDS.has(field));

const dayOf = (date: Date | null): string | null => (date === null ? null : date.toISOString().slice(0, 10));
const slotOf = (row: Row): BlockSlot => ({ dayOfWeek: row.dayOfWeek, startTime: hhmm(row.startTime), endTime: hhmm(row.endTime), recurrence: row.recurrence, startDate: dayOf(row.startDate), endDate: dayOf(row.endDate) });

/** Where a patch puts a lesson in time, as `day|start|end`, or null when it stands where it is put. */
function targetOf(row: Row, patch: MassEditPatchDto): { dayOfWeek: number; startTime: string; endTime: string } | null {
  const target = {
    dayOfWeek: patch.dayOfWeek ?? row.dayOfWeek,
    startTime: patch.startTime ?? hhmm(row.startTime),
    endTime: patch.endTime ?? hhmm(row.endTime),
  };
  return target.dayOfWeek === row.dayOfWeek && target.startTime === hhmm(row.startTime) && target.endTime === hhmm(row.endTime) ? null : target;
}

/** Which applied lesson says each break taken (a card's on its first): one that lands on the break's day, else the first. */
function lessonsToSayBy(applied: ReadonlyArray<{ item: Item }>, byId: ReadonlyMap<string, Row>, taken: ReadonlyArray<LunchWarning | DayRuleWarning>): Map<string, Array<LunchWarning | DayRuleWarning>> {
  const by = new Map<string, Array<LunchWarning | DayRuleWarning>>();
  for (const warning of taken) {
    const day = Number(warning.params['day']);
    const found = applied.find(({ item }) => (item.patch.dayOfWeek ?? byId.get(item.lessonId)!.dayOfWeek) === day) ?? applied[0];
    if (found) by.set(found.item.lessonId, [...(by.get(found.item.lessonId) ?? []), warning]);
  }
  return by;
}

/**
 * The 409 of a request told to cancel that has lessons that cannot go: nothing was written, and it says how many go and how many do not, and WHICH and WHY (g535 L-9): the
 * request that is sent without a question before it (the undo of the toast) has no dry run to read the lessons from. The problem forwards only flat params (a list is a string
 * under 200 characters), so: the first lessons that cannot go (`lessonIds`, five at most, in the order of the request), what they were refused for (`reasons`, each rule once),
 * how many were changed by somebody else since the page read them (`changed`), are a förläggning's (`placed`) and are in a ring (`ring`). The sentence names the first of them
 * as the judge said it, with the requirement.
 */
function clashesOf(
  outcome: { applied: ReadonlyArray<{ item: Item }>; refused: ReadonlyArray<{ item: Item; refusal: Refusal }> },
  total: number,
  order: ReadonlyMap<string, number>,
  ring: ReadonlySet<string>,
  onTray: ReadonlySet<string> = new Set(),
): ConflictException {
  // By lesson, and not by item: a card that cannot go is all its lessons, in the order of the request.
  const going = outcome.applied.reduce((sum, entry) => sum + membersOf(entry.item).length, 0);
  const refused = outcome.refused
    // A request that changes the lock and nothing else is not set aside either (g563): a lesson that cannot be locked (the class's break, since the judge asks it of a lock in place) is left unlocked, and
    // is said as the cards are, not parkable.
    .flatMap((entry) => membersOf(entry.item).map((lessonId) => ({ item: { lessonId, ring: ring.has(entry.item.lessonId), card: entry.item.card !== undefined || isLockOnly(entry.item.patch) }, refusal: entry.refusal })))
    .sort((a, b) => order.get(a.item.lessonId)! - order.get(b.item.lessonId)!);
  const reasons: string[] = [];
  for (const entry of refused) for (const reason of entry.refusal.reasons) if (!reasons.includes(reason) && [...reasons, reason].join(',').length <= 200) reasons.push(reason);
  const first = refused[0]!;
  const inRing = refused.filter((entry) => entry.item.ring).length;
  // What PARK sets aside (g544 L-5): a lesson the judge refused for a clash, and neither a ring nor a card. The others stay as they are, and a sentence that offers to park the rest of a
  // ring offers what is not done.
  const parkable = refused.filter((entry) => entry.refusal.code === MASTER_LESSON_REFUSED && !entry.item.ring && !entry.item.card && !onTray.has(entry.item.lessonId)).length;
  // What the caller may choose now, in a field of its own (g553 L-10): the explanation is what a refused undo says, and the choices are what the dialog adds. Under 200 characters, as every param.
  const choices =
    parkable === refused.length
      ? 'Välj att ändra de som går och parkera resten, att ändra de som går och låta resten stå kvar, eller att avbryta.'
      : parkable > 0
        ? `Välj att ändra de som går och parkera de ${parkable} som går att parkera (de andra ${refused.length - parkable} står kvar), att ändra de som går och låta alla ${refused.length} stå kvar, eller att avbryta.`
        : going > 0
          ? `Parkera ställer inte undan någon av dem. Välj att ändra de ${going} som går och låta de ${refused.length} stå kvar som de är, eller avbryt.`
          : 'Parkera ställer inte undan någon av dem, och ingen lektion går, så det finns inget att ändra nu.';
  // The lessons of a card that cannot be put back because they have been set aside (BLOCK_CARD_STALE), once each and the first five: the sentence names them, and a client that wants them as ids has them here (g553).
  const missing = [...new Set(refused.flatMap((entry) => (entry.refusal.missing ? entry.refusal.missing.split(',') : [])))].slice(0, 5);
  const sentence = [
    `${going} av ${total} lektioner går och ${refused.length} krockar, så ingenting ändrades.`,
    first.refusal.message === '' ? null : `Först i listan: ${first.refusal.message}`,
    inRing > 0 ? `${inRing} av dem är en ring. ${MASS_EDIT_RING_SENTENCE}` : null,
  ];
  return new ConflictException({
    message: sentence.filter((part) => part !== null).join(' '),
    code: MASS_EDIT_HAS_CLASHES,
    params: {
      going,
      clashing: refused.length,
      changed: refused.filter((entry) => entry.refusal.code === LESSON_CHANGED).length,
      placed: refused.filter((entry) => entry.refusal.code === LESSON_IS_PLACED).length,
      ring: inRing,
      parkable,
      lessonIds: refused.slice(0, 5).map((entry) => entry.item.lessonId).join(','),
      choices,
      ...(missing.length > 0 ? { missingLessonIds: missing.join(',') } : {}),
      reasons: reasons.join(','),
    },
  });
}

@Injectable()
export class MassEditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly masters: MasterLessonsService,
    private readonly versions: ScheduleVersionsService,
    private readonly splits: LessonSplitService,
  ) {}

  async edit(dto: MassEditDto, user: AuthenticatedUser): Promise<MassEditResult> {
    // More lessons than any request takes, in Swedish (the validator only holds the size of what it looks at), and the two lists that say what the question said: they hold lessons of the request (g563 L-3).
    if (dto.items.length > MASS_EDIT_MAX_LOCK_ITEMS) throw new BadRequestException({ message: tooManyLessonsSentence(dto.items.length), code: MASS_EDIT_TOO_MANY, params: { max: capOfItems(dto.items) } });
    for (const [name, list] of [['expectedClashing', dto.expectedClashing], ['expectedParked', dto.expectedParked]] as const) {
      if (list !== undefined && list.length > MASS_EDIT_MAX_LOCK_ITEMS) throw new BadRequestException({ message: `${name}: högst ${MASS_EDIT_MAX_LOCK_ITEMS} lektioner, som frågan sa (${list.length} är för många).`, code: MASS_EDIT_TOO_MANY, params: { max: MASS_EDIT_MAX_LOCK_ITEMS } });
    }
    const ids = dto.items.map((item) => item.lessonId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException({ message: 'items: a lesson is named twice.', code: REQUEST_NOT_VALID, params: { reason: 'NAMED_TWICE' } });
    // A change from a week, and its undo, are changes of teacher alone: what else a lesson is changed in has no part of the year to apply to.
    const cuts = dto.from !== undefined || dto.items.some((item) => item.mergeInto !== undefined);
    if (cuts) {
      // Without `from` the request is the Ångra: it takes the locks off again, of a part and of a lesson that was changed whole (it started at the week or after it).
      if (dto.items.some((item) => !changesTeacherOnly(item.patch, dto.from === undefined) || item.card !== undefined || (dto.from !== undefined && item.mergeInto !== undefined))) {
        throw new BadRequestException({ message: 'from: bara ett byte av lärare kan gälla från en vecka.', code: REQUEST_NOT_VALID, params: { reason: 'FROM_ONLY_TEACHER' } });
      }
      const fromCap = dto.items.some((item) => item.patch.coTeacherId !== undefined) ? MASS_EDIT_FROM_CO_CAP : MASS_EDIT_FROM_CAP;
      if (dto.items.length > fromCap) throw new BadRequestException({ message: `items: högst ${fromCap} lektioner åt gången för ett byte av lärare från en vecka (${dto.items.length} är för många).`, code: MASS_EDIT_TOO_MANY, params: { max: fromCap } });
      // A lesson that is refused is set aside WHOLE (the tray has no weeks), and the undo of a request that did that is a request the rule above refuses (it puts a lesson back on the board, which is no change of teacher):
      // a change from a week leaves what cannot go where it is (KEEP) or is cancelled (CANCEL), and the page offers nothing else for a teacher (g685).
      if (dto.from !== undefined && dto.onClash === 'PARK') throw new BadRequestException({ message: 'from: ett byte av lärare från en vecka ställer inte undan någon lektion (PARK): välj KEEP eller CANCEL.', code: REQUEST_NOT_VALID, params: { reason: 'FROM_NOT_PARK' } });
    }
    // A lesson with nothing to change is no request: it would be counted as one that goes, and a request of only those would save a version of nothing (g535 L-8).
    if (dto.items.some((item) => !changesSomething(item.patch))) throw new BadRequestException({ message: 'items: varje lektion säger vad den ändras till (en dag, en tid, en sal, en lärare, ett lås, en lektion som ställs undan eller ett undantag).', code: REQUEST_NOT_VALID, params: { reason: 'ITEM_CHANGES_NOTHING' } });
    // What a request may hold depends on what it changes: what a lesson costs depends on what it changes, and a lock alone costs least (`MASS_EDIT_CAPS` and `MASS_EDIT_MAX_LOCK_UNITS`, mass-edit.dto.ts). In Swedish, with the
    // numbers, for the client that is not the page (the page counts before it asks, and its button is off for more).
    const kinds = [...new Set(dto.items.map((item) => capKindOf(item.patch)))];
    const judged = kinds.filter((kind): kind is Exclude<typeof kind, 'lock'> => kind !== 'lock');
    if (judged.length > 0) {
      // The cap of the dearest kind in the request: a lesson that is judged costs what its kind costs (`MASS_EDIT_CAPS`), and the request holds the year for 15 s (mass-edit.dto.ts says the measure).
      const limiting = judged.reduce((least, kind) => (capOfKind(kind) < capOfKind(least) ? kind : least));
      if (dto.items.length > capOfKind(limiting)) {
        throw new BadRequestException({
          message: `items: högst ${capOfKind(limiting)} lektioner åt gången för ${MASS_EDIT_CAP_WORDS[limiting]} (${dto.items.length} är för många). En ändring som bara gäller låset får vara fler, högst ${MASS_EDIT_MAX_LOCK_UNITS}.`,
          code: MASS_EDIT_TOO_MANY,
          params: { max: capOfKind(limiting) },
        });
      }
    }
    // A name the school gives a version is held to what a named version is (a name you can see, no NUL: the database refuses that one with a 500 after the lock is taken).
    if (dto.versionName !== undefined && dto.versionName.trim() !== '') requireVersionName(dto.versionName);
    try {
      return await this.inOneTransaction(user, ids.length, (tx) => this.editIn(tx, dto, user));
    } catch (error) {
      if (error instanceof RolledBackWithResult) return error.result;
      throw error;
    }
  }

  /**
   * Ta bort i mängd (g683 F2): every lesson removed as DELETE /master-lessons/:id removes it (its published lessons that have not begun, the change log, the halves cut from it),
   * in ONE transaction after a safety version. Direkt asks its question at the first lesson that reaches families, and nothing is written when it is not answered.
   */
  async removeMany(dto: MassDeleteDto, user: AuthenticatedUser): Promise<MassDeleteResult> {
    // The ids as the database prints them: the validator takes upper case, and one lesson in two spellings is a lesson named twice (g683b).
    const ids = dto.lessonIds.map((id) => id.toLowerCase());
    this.holdToDeleteCap(ids.length, 'tas bort');
    if (new Set(ids).size !== ids.length) throw new BadRequestException({ message: 'lessonIds: a lesson is named twice.', code: REQUEST_NOT_VALID, params: { reason: 'NAMED_TWICE' } });
    return this.inOneTransaction(user, ids.length, async (tx) => {
      const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
      const rows = await tx.masterLesson.findMany({ where: { id: { in: ids } }, select: { id: true, academicYearId: true } });
      if (rows.length !== ids.length) throw lessonsGone(ids, rows);
      const yearId = rows[0]!.academicYearId;
      if (rows.some((row) => row.academicYearId !== yearId)) throw new BadRequestException({ message: 'lessonIds: lessons of one läsår.', code: REQUEST_NOT_VALID, params: { reason: 'LESSONS_OF_TWO_YEARS' } });
      await lockYearForRegeneration(tx, yearId);
      // The lock waited for whoever held the year: a lesson a colleague has taken away meanwhile is said as the ones that were gone before (with its code), and not as the 404 of a removal of nothing (g683b).
      const held = await tx.masterLesson.findMany({ where: { id: { in: ids } }, select: { id: true } });
      if (held.length !== ids.length) throw lessonsGone(ids, held);
      // The version marks the lessons about to be removed, with the calendar rows each has: what their Ångra puts back and knits to them again.
      const rowsOf = new Map<string, string[]>(ids.map((id) => [id, []]));
      for (const row of await tx.calendarLesson.findMany({ where: { masterLessonId: { in: ids } }, select: { id: true, masterLessonId: true } })) rowsOf.get(row.masterLessonId!)!.push(row.id);
      const version = await this.versions.snapshotInTransaction(tx, yearId, 'Före borttagning', user, rowsOf);
      if (ids.length * ROWS_PER_LESSON >= KEY_PLAN_ROWS) await renewKeyPlansForRemoval(tx);
      // The published rows of all of them, in id order, before the first lesson's are taken (hold-lesson-rows.ts).
      await holdRowsOfLessons(tx, mode, ids);
      let removedCalendarLessons = 0;
      for (const id of ids) removedCalendarLessons += (await this.masters.remove(id, user, tx)).removedCalendarLessons;
      return { deleted: ids.length, removedCalendarLessons, versionId: version.id };
    });
  }

  /**
   * The Ångra of removeMany: the lessons put back from the version saved before they were removed, under their own ids and with every field (g683b F1, F3), by the
   * rules of a version restore and not of a new lesson: no judge, and D1's rule that a teacher, a room and a class stand once at a time as everywhere. In Utkast their
   * published lessons are theirs again; in Direkt those that were removed come back when the calendar is next published. Refused, with nothing written, when one stands
   * already, when anything has happened to one since the version but its removal, when the version does not hold one, and when a time is taken.
   */
  async createMany(dto: MassRestoreDto, user: AuthenticatedUser): Promise<{ lessonIds: string[]; warnings?: LunchWarning[] }> {
    const ids = dto.lessonIds.map((id) => id.toLowerCase());
    this.holdToDeleteCap(ids.length, 'läggs tillbaka');
    if (new Set(ids).size !== ids.length) throw new BadRequestException({ message: 'lessonIds: a lesson is named twice.', code: REQUEST_NOT_VALID, params: { reason: 'NAMED_TWICE' } });
    try {
      return await this.inOneTransaction(user, ids.length, async (tx) => {
        const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
        const version = await tx.scheduleVersion.findUnique({ where: { id: dto.versionId }, select: { schoolId: true, academicYearId: true, createdAt: true, lessons: true } });
        if (!version) throw new NotFoundException({ message: 'Versionen som sparades före borttagningen har tagits bort, så Ångra går inte.', code: RESTORE_VERSION_GONE, params: {} });
        await lockYearForRegeneration(tx, version.academicYearId);
        const standing = await tx.masterLesson.findMany({ where: { id: { in: ids } }, select: { id: true } });
        if (standing.length > 0) throw restoreRefused(RESTORE_ALREADY_BACK, 'En eller flera av lektionerna finns redan igen, så Ångra går inte.');
        // The version is the latest for these lessons: since it was saved, one thing has happened to each of them, its removal.
        const since = await tx.scheduleChangeLog.findMany({ where: { masterLessonId: { in: ids }, createdAt: { gte: version.createdAt } }, select: { masterLessonId: true, action: true } });
        const latest = ids.every((id) => {
          const own = since.filter((entry) => entry.masterLessonId === id);
          return own.length === 1 && own[0]!.action === 'DELETE';
        });
        // No judge puts a lesson back, so the break the lessons take from their weekdays is said by the finished week against the week before them.
        const back = new Set(ids);
        const days = (version.lessons as unknown as Array<{ id: string; dayOfWeek: number }>).filter((lesson) => back.has(lesson.id)).map((lesson) => lesson.dayOfWeek);
        const lunchWorld = await lunchWorldOf(tx, user, version.academicYearId, version.schoolId);
        const before = lunchWorld === null ? [] : await lunchLackingOnBoard(tx, lunchWorld, days);
        if (!latest || !(await this.versions.putBackInTransaction(tx, version, ids))) {
          throw restoreRefused(RESTORE_VERSION_OUTDATED, 'Lektionerna har ändrats sedan de togs bort, så Ångra går inte. Versionen ”Före borttagning” i Versioner har dem.');
        }
        await this.masters.recreatedIn(tx, version.schoolId, ids, user, mode);
        const warnings = lunchWorld === null ? [] : lunchTakenBy(before, await lunchLackingOnBoard(tx, lunchWorld, days));
        return { lessonIds: ids, ...(warnings.length > 0 ? { warnings } : {}) };
      });
    } catch (error) {
      // D1's rule is asked when the transaction is to be confirmed, so it arrives here and not from a statement.
      const clash = lessonExclusionOf(error);
      if (clash) throw restoreRefused(RESTORE_SLOT_TAKEN, 'En av tiderna är upptagen, så Ångra går inte. Versionen ”Före borttagning” i Versioner har lektionerna.');
      // A room, a teacher or a class a lesson names has been removed since: it would fail the same way every time, so it is said as a refusal and the step is dropped.
      if (rawKeyRefusal(error) === 'FOREIGN_KEY') throw restoreRefused(RESTORE_REFERENCE_GONE, 'Något som en lektion hänvisar till (en sal, lärare, klass, elev eller ett ämne) har tagits bort, så Ångra går inte.');
      throw error;
    }
  }

  private holdToDeleteCap(count: number, doing: 'tas bort' | 'läggs tillbaka'): void {
    if (count > MASS_DELETE_CAP) throw new BadRequestException({ message: `Högst ${MASS_DELETE_CAP} lektioner åt gången ${doing} (${count} är för många).`, code: MASS_EDIT_TOO_MANY, params: { max: MASS_DELETE_CAP } });
  }

  /** One transaction held to the mass edit's time, with its answers to a write conflict and to time running out. */
  private async inOneTransaction<T>(user: AuthenticatedUser, lessons: number, work: (tx: PrismaClient) => Promise<T>): Promise<T> {
    try {
      // The lessons are written one by one through the hand edit's write and the transaction has no batch: what each of them asks of its room (the room, the subject, the year's groups, the pupils of
      // the classes, the school's rules) is the same answer for all of them, and is read once (read-memo.ts; g771 L2).
      return await this.prisma.withRls(user, (tx) => (beginReadMemo(tx), work(tx)), { timeoutMs: massEditTimeoutMs() });
    } catch (error) {
      if (isWriteConflict(error)) throw writeConflict();
      // The year's lock's 5 s hold to the COMMIT too, where the rule against a double booking takes the year's lesson lock (ML409): a wait past them ends the transaction with a 55P03 from the
      // commit, which no catch inside the body sees. 409 SCHEDULE_BUSY with nothing written, as a restore answers it (g675 I-3).
      if (isLockTimeout(error)) throw scheduleBusyUnnamed();
      // The transaction was rolled back when its time ran out, so a second try is as safe as the first.
      if (outOfTime(error) === 'ran out') {
        const seconds = Math.round(massEditTimeoutMs() / 1000);
        throw new ConflictException({
          message: `Ändringen hann inte på ${seconds} sekunder, så ingenting skrevs och ingen version sparades. Ändra färre lektioner åt gången.`,
          code: MASS_EDIT_TIMED_OUT,
          params: { lessons, seconds },
        });
      }
      throw error;
    }
  }

  private async editIn(tx: PrismaClient, dto: MassEditDto, user: AuthenticatedUser): Promise<MassEditResult> {
    const dryRun = dto.dryRun === true;
    // A question writes nothing that stays, so no hand edit's lunch lock is taken for it (lunch-break-reads.ts markAsQuestion, g568).
    if (dryRun) markAsQuestion(tx);
    // The lessons whose published lessons moved or went: the classes are told once for all of them, and not once for each (a pupil whose morning moved gets one notice).
    const told: MasterLessonResult[] = [];
    const onClash: MassEditOnClash = dto.onClash ?? 'CANCEL';
    const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));

    // The lessons as they stand, under row-level security (another school's are not found).
    const readRows = async (): Promise<Row[]> => {
      // The lesson an Ångra puts a part together with is asked for in the same read: deleted since, it is said as any gone lesson is (g685 F4).
      const wanted = [...new Set(dto.items.flatMap((item) => (item.mergeInto === undefined ? [item.lessonId] : [item.lessonId, item.mergeInto])))];
      const found: Row[] = await tx.masterLesson.findMany({
        where: { id: { in: wanted } },
        select: {
          id: true,
          academicYearId: true,
          studentGroupId: true,
          subjectId: true,
          recurrence: true,
          startDate: true,
          endDate: true,
          exemptFrom: true,
          dayOfWeek: true,
          startTime: true,
          endTime: true,
          roomId: true,
          teacherId: true,
          coTeacherId: true,
          isLocked: true,
          isParked: true,
        },
      });
      if (found.length !== wanted.length) throw lessonsGone(wanted, found);
      const marked = new Set(dto.items.map((item) => item.lessonId));
      return found.filter((row) => marked.has(row.id));
    };
    // The year's lock is the year's of THESE lessons, so they are read before it.
    let rows = await readRows();
    const yearId = rows[0]!.academicYearId;
    if (rows.some((row) => row.academicYearId !== yearId)) throw new BadRequestException({ message: 'items: lessons of one läsår.', code: REQUEST_NOT_VALID, params: { reason: 'LESSONS_OF_TWO_YEARS' } });
    // A request that changes the lock alone is counted in units, before the lock of the year: a lesson 1, and a lesson with an exemption 2 (the unlock ends it, and the undo says it again, which
    // asks the judge and costs twice as much). More than the cap is a 400 now and not a 409 MASS_EDIT_TIMED_OUT after fifteen seconds with the year held.
    if (dto.items.every((item) => isLockOnly(item.patch))) {
      const withExemption = new Set(rows.filter((row) => exemptionsOf(row.exemptFrom).length > 0).map((row) => row.id));
      const units = dto.items.reduce((sum, item) => sum + ((item.patch.exempt?.length ?? 0) > 0 || (item.patch.isLocked === false && withExemption.has(item.lessonId)) ? 2 : 1), 0);
      if (units > MASS_EDIT_MAX_LOCK_UNITS) {
        throw new BadRequestException(
          { message: `items: ändringen av låset är för stor: ${dto.items.length} lektioner räknas som ${units} (en lektion med undantag med flit räknas som två, eftersom Ångra säger undantaget igen), och högst ${MASS_EDIT_MAX_LOCK_UNITS} går att ändra i en transaktion.`, code: MASS_LOCK_TOO_LARGE, params: { lessons: dto.items.length, units, max: MASS_EDIT_MAX_LOCK_UNITS } },
        );
      }
    }
    // Two lessons of one card that both say how the card is undone is a request that is wrong whatever the timetable holds (g545 L-7): said here, before the year's lock and the safety version
    // are taken for it (it would hold the exclusive lock for the version's cost and then roll back). Only an undo of two or more cards carries `card` twice, and only that one looks; the
    // reading is the one the loop makes again after the lock, which is the one that decides.
    if (dto.items.filter((item) => item.card !== undefined).length > 1) await this.cardsOf(tx, dto.items, new Map(rows.map((row) => [row.id, row])));

    // EXCLUSIVE for a write, as Ta in and the other writers of many lessons take it; a dry run writes nothing that stays and takes the hand edit's own share (inside updateIn).
    if (!dryRun) {
      await lockYearForRegeneration(tx, yearId);
      // AFTER the lock, read again: waiting for it is waiting for the hand edits that were under way (they hold the year's share), and one of them may have written a lesson of
      // the selection in the meantime. What the lessons held before the first read is what the plan is ordered by and what the undo puts back: put back from the reading
      // before the lock it would take a colleague's change with it, and `expected` would not stop it (the undo expects what THIS change gave).
      rows = await readRows();
    }
    const byId = new Map(rows.map((row) => [row.id, row]));

    // Before the first write, in THIS transaction.
    const version = dryRun
      ? null
      : await this.versions.snapshotInTransaction(tx, yearId, dto.versionName?.trim() || 'Före mängdändring', user);

    // The exemptions the lessons stand with, for the undo to say again: a lesson moved out of the time it was exempt for loses the exemption (it is for the time it was given for).
    const exemptions: ReadonlyMap<string, readonly ExemptableRule[]> = dryRun
      ? new Map()
      : new Map((await tx.masterLesson.findMany({ where: { id: { in: dto.items.map((item) => item.lessonId) } }, select: { id: true, exemptFrom: true } })).map((entry) => [entry.id, exemptionsOf(entry.exemptFrom)]));

    // The cards the selection holds whole (g535 L-7): each is one item of the loop, written as the card it is, and its other lessons are written with it.
    const cards = await this.cardsOf(tx, dto.items, byId);
    const absorbed = new Set([...cards.values()].flatMap((card) => card.members.slice(1)));
    // The order a selection is written in knows the minutes between two lessons (changeover.ts): a lesson moved to within them of the place another lesson of the set leaves waits for it, as one moved
    // onto it does. Asked only of a selection that moves lessons in time (one lesson has nothing to wait for), from the ramtider the judge reads for the same transaction (frameRowsOf: one read).
    const movesInTime = dto.items.length > 1 && dto.items.some((item) => item.patch.dayOfWeek !== undefined || item.patch.startTime !== undefined || item.patch.endTime !== undefined);
    const corridor = movesInTime
      ? widestCorridor((await frameRowsOf(tx, requireSchoolId(user), readsOfTransaction(tx))).map((frame) => ({ min: frame.minGradeLevel, max: frame.maxGradeLevel, changeover: frame.changeoverMinutes })))
      : 0;
    const planned = dto.items
      .filter((item) => !absorbed.has(item.lessonId))
      .map((item): Item => {
        const row = byId.get(item.lessonId)!;
        const from = { dayOfWeek: row.dayOfWeek, startMinutes: minutes(row.startTime), endMinutes: minutes(row.endTime) };
        const to = {
          dayOfWeek: item.patch.dayOfWeek ?? from.dayOfWeek,
          startMinutes: item.patch.startTime !== undefined ? minutesOfClock(item.patch.startTime) : from.startMinutes,
          endMinutes: item.patch.endTime !== undefined ? minutesOfClock(item.patch.endTime) : from.endMinutes,
        };
        const moves = to.dayOfWeek !== from.dayOfWeek || to.startMinutes !== from.startMinutes || to.endMinutes !== from.endMinutes;
        const card = cards.get(item.lessonId);
        // A card holds what its lessons hold together, and takes nothing new: it waits (or is waited for) for the place only.
        const holds = card
          ? (() => {
              const all = [...new Set(card.members.flatMap((id) => holdsOf(byId.get(id)!, {}).from))];
              return { from: all, to: all };
            })()
          : holdsOf(row, item.patch);
        return { lessonId: item.lessonId, from, to: moves ? to : null, holds, ...(corridor > 0 ? { corridor } : {}), patch: item.patch, ...(item.mergeInto !== undefined ? { mergeInto: item.mergeInto } : {}), ...(card ? { card } : {}) };
      });

    // A lesson of a parallel block that is set aside leaves the block (g553): its card is a card no more, and the lessons that stay stand beside nothing of it. A hand edit says nothing of it, and
    // a selection is where it matters (a whole card set aside lesson by lesson leaves the block without it until the lessons are put back one by one). Said as a block that is split is said, and
    // before the write: it is read here, from the lessons as they stand, so that a question says it and a lesson of the card is not judged by what an earlier lesson of it has left.
    const leavingBlock = new Map<string, string>();
    for (const item of dto.items) {
      const row = byId.get(item.lessonId)!;
      if (item.patch.isParked !== true || row.isParked) continue;
      const block = await readLessonBlock(tx, row);
      if (block !== null && block.siblings.length > 0) leavingBlock.set(item.lessonId, block.name);
    }

    // Many lessons are about to be moved, taken and written together with their dated rows, and what hangs on a row (a LEAD, a copy) is checked against the lesson by key, one
    // check for each: the lessons and what hangs on them are analysed and the plans a connection kept from tables of a page or two are thrown away first, once (plan-hygiene.ts, L-1,
    // g580 M-1). A dry run does the same writes and rolls them back.
    if (planned.length * ROWS_PER_LESSON >= KEY_PLAN_ROWS) await renewKeyPlansForRemoval(tx);
    let savepoints = 0;
    /** One try of one lesson (or of a card): kept when it goes, rolled back to the savepoint when the judge refuses it, the whole request ended for anything else. */
    const attempt = async (item: Item): Promise<Attempt<Written, Refusal>> => {
      const name = `mass_edit_${(savepoints += 1)}`;
      await tx.$executeRawUnsafe(`SAVEPOINT ${name}`);
      // The lessons the write puts on the list to tell are taken off it again when the write is rolled back (a card whose lock cannot be taken off is refused AFTER its move has told).
      const toldBefore = told.length;
      try {
        const result: Written = item.card ? await this.writeCard(tx, item, item.card, user, told) : await this.writeLesson(tx, item, byId.get(item.lessonId)!, dto.from, user, told, counted);
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`);
        return { kind: 'APPLIED', result };
      } catch (error) {
        // A dry run is asked "what would this do", not "would the school be asked": the write has been made when the question is thrown (it is thrown after
        // the published lessons have moved), and the dry run keeps it, so that the lessons after it are judged with it there, and rolls everything back at the end.
        if (dryRun && isDirectReachQuestion(error)) {
          await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`);
          return { kind: 'APPLIED', result: null };
        }
        told.length = toldBefore;
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${name}`);
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`);
        const refusal = refusalOf(error);
        if (refusal) return { kind: 'REFUSED', refusal: isLockOnly(item.patch) ? { ...refusal, message: withoutLayAnyway(refusal.message) } : refusal };
        throw error;
      }
    };

    // THE BREAK AFTER THE CHANGE (MEDEL 3, g789): the judge is asked one lesson at a time, so one laid before another had moved out is told of a break the class has when the change is done, and
    // dropping that statement can leave a class that lacks it unnamed. So a request that moves a standing lesson is told of the finished week against the week as it stood, for the days its lessons
    // land on (the days they leave only get freer). One that only lifts lessons off the tray frees no hour: what the judge said of each, every class it takes, holds of the finished week, and nothing
    // more is read (the undo of a park is at its statement budget). A change of a room, a teacher or the lock takes no break.
    const taking = dto.items.filter((item) => takesHours(byId.get(item.lessonId)!, item));
    const lunchDays = [...new Set(taking.map((item) => item.patch.dayOfWeek ?? byId.get(item.lessonId)!.dayOfWeek))];
    const moves = taking.some((item) => !byId.get(item.lessonId)!.isParked);
    const lunchWorld = moves ? await lunchWorldOf(tx, user, yearId, requireSchoolId(user)) : null;
    // One set of reads for before and after: what a change of lessons does not write is read once (MASS_EDIT_STATEMENT_BUDGET).
    const lunchReads = new ConflictReads();
    const lackedBefore = lunchWorld === null ? [] : await lunchLackingOnBoard(tx, lunchWorld, lunchDays, false, lunchReads);
    // "Max lektioner per dag" is asked the same way, of the finished week (dayCapBrought); where the lunch was asked, its reads of the weekdays' lessons are the ones counted.
    const capWorld = { academicYearId: yearId, schoolId: requireSchoolId(user) };
    // Also when the request only lifts lessons off the tray: a lifted lesson fills a day, and one reading of the week serves them all where the judge would read the day for each.
    const cap = taking.length > 0 ? await dayCapOf(tx, capWorld.schoolId, readsOfTransaction(tx)) : null;
    // Nor does a write ask for itself whether a class is left with no lesson before a rast that asks for one: asked once, of the finished week (below).
    const counted: LessonWriteOptions = { ...(cap === null ? {} : { capByCaller: true }), rastByCaller: true, parkedByCaller: true };
    if (cap !== null && lunchWorld === null) await readStandingDays(tx, lunchReads, yearId, lunchDays);
    const heldBefore = cap === null ? null : await readCapDays(tx, capWorld, lunchDays, lunchReads);

    // A lesson the judge refused for a clash is tried once more only when a lesson went through from a place it asks for; what is refused for another reason (LESSON_CHANGED, LESSON_IS_PLACED) is not made any different by the others.
    // The published rows of every lesson that is written, in id order, before the first is (hold-lesson-rows.ts). A request that changes the lock alone writes no row.
    if (!dto.items.every((item) => isLockOnly(item.patch))) {
      // The lessons a card's move takes along are held with them (a follower of a lower id is else taken after the lessons named: g692, probe-radlas (rl-g)).
      const followers = mode === 'DRAFT' || cards.size === 0 ? [] : await followersOfCards(tx, [...cards.keys()]);
      await holdRowsOfLessons(tx, mode, [...dto.items.flatMap((item) => (item.mergeInto === undefined ? [item.lessonId] : [item.lessonId, item.mergeInto])), ...followers]);
    }
    const outcome = await writeUntilStill(orderOf(planned), attempt, undefined, (item, refusal, wentThrough) => refusal.code === MASTER_LESSON_REFUSED && couldHaveMadeRoom(item, wentThrough));

    // The lessons refused that wait for each other (g535 L-6): no order lets one of them through, and each is refused because of the others of the ring.
    const ring = ringOf(outcome.refused.filter((refused) => refused.refusal.code === MASTER_LESSON_REFUSED).map((refused) => refused.item));

    const order = new Map(dto.items.map((item, index) => [item.lessonId, index]));
    // The write is held to the answer it was sent for (g553): a lesson that clashes now and that the question did not say clashed is a lesson the question said goes. Nothing is written for it
    // (the error rolls the transaction back, the lessons written before it with it), and the page asks again. It is the lessons and not their number: the right number can be the wrong lessons.
    const asked = dto.expectedClashing === undefined ? null : new Set(dto.expectedClashing);
    const refusedIds = outcome.refused.flatMap((entry) => membersOf(entry.item));
    if (asked && onClash !== 'CANCEL' && !dryRun) {
      const surprising = refusedIds.filter((lessonId) => !asked.has(lessonId));
      if (surprising.length > 0) throw await this.answerChanged(tx, outcome, dto.items.length, surprising, order);
    }

    // The question said which of them are set aside (g563, `expectedParked`): a lesson that would be set aside now and was not among them is a lesson the question said stays (a ring a colleague's
    // change has dissolved, a card of which a colleague has set one lesson aside), and nothing is written for it, as for a lesson that clashes now and was said to go. The same lessons the loop
    // below sets aside: a clash, neither a ring nor a card, and not on the tray already.
    if (dto.expectedParked !== undefined && onClash === 'PARK' && !dryRun) {
      const said = new Set(dto.expectedParked);
      const surprising = outcome.refused
        .filter((refused) => refused.refusal.code === MASTER_LESSON_REFUSED && !ring.has(refused.item.lessonId) && !refused.item.card && !byId.get(refused.item.lessonId)!.isParked && !said.has(refused.item.lessonId))
        .map((refused) => refused.item.lessonId);
      if (surprising.length > 0) throw await this.answerChanged(tx, outcome, dto.items.length, surprising, order, 'SET_ASIDE');
    }

    // The lessons that cannot go, set aside when that is what was asked (and in a write only: a dry run says how many, and parks nobody). Not a ring: set aside, the
    // lessons that only wait for each other would be taken off the timetable for a change that is possible as a swap. `KEEP` leaves them as they are.
    const parked: Array<{ item: Item; refusal: Refusal; result: MasterLessonResult }> = [];
    if (onClash === 'PARK' && !dryRun) {
      for (const refused of outcome.refused.filter((entry) => !isLockOnly(entry.item.patch))) {
        // A card is not set aside either: its lessons would leave the block one by one (g535 L-7).
        if (refused.refusal.code !== MASTER_LESSON_REFUSED || ring.has(refused.item.lessonId) || refused.item.card) continue;
        // A lesson that is on the tray already (a colleague has set it aside since the question, or the request puts it back and it clashes where it is put) has nothing to be set aside from: it is
        // left as it is and said as refused. Counted as set aside it would have an undo step that lifts it off the tray, and the undo would put on the timetable a lesson that stood on the tray before
        // the request (g563).
        if (byId.get(refused.item.lessonId)!.isParked) continue;
        // Nothing the page expected of it any more: the lesson is set aside as it stands now, which is what is read, not what the page saw.
        const result = await this.masters.updateIn(tx, refused.item.lessonId, { isParked: true }, user, told, { rastByCaller: true });
        parked.push({ ...refused, result });
      }
    }

    // Written in this transaction, so a request that is refused or rolled back tells nobody, and delivered after the commit. A question tells nobody.
    const people = dryRun ? 0 : await this.masters.tellOnce(tx, requireSchoolId(user), told, user.userId);

    // Read for the days a change was written on: a refused one put hours nowhere, and its day would be told what another change did to the parts of the läsår there.
    const writtenDays = new Set(outcome.applied.filter(({ item }) => takesHours(byId.get(item.lessonId)!, item)).map(({ item }) => item.patch.dayOfWeek ?? byId.get(item.lessonId)!.dayOfWeek));
    let taken: Array<LunchWarning | DayRuleWarning> = [];
    if (writtenDays.size > 0 && (lunchWorld !== null || cap !== null)) {
      forgetWrittenLessons(lunchReads, yearId);
      if (lunchWorld !== null) taken = lunchTakenBy(lackedBefore, await lunchLackingOnBoard(tx, lunchWorld, writtenDays, false, lunchReads));
      if (cap !== null) {
        const days = [...writtenDays];
        if (lunchWorld === null) await readStandingDays(tx, lunchReads, yearId, days);
        taken = [...taken, ...(await dayCapBrought(tx, capWorld, lunchReads, heldBefore!, await readCapDays(tx, capWorld, days, lunchReads), cap))];
      }
    }
    // The lesson a rast asks before it (board-rast-before.ts), of the finished week against the week as it stood; a school with no such rast notes none and asks nothing.
    const written: MasterLessonResult[] = [];
    const stood = new Map<string, SwapSlot>();
    for (const { item, result } of outcome.applied) {
      if (result === null) continue;
      const row = byId.get(item.lessonId)!;
      // The lessons of a card, and of one that followed it, stood on the card's one time.
      for (const lesson of item.card ? (result as CardWrite).moved.lessons : [result as CutWrite]) {
        written.push(lesson);
        if (!row.isParked) stood.set(lesson.id, { dayOfWeek: row.dayOfWeek, startMinutes: minutes(row.startTime), endMinutes: minutes(row.endTime) });
      }
    }
    // The lessons set aside because they clashed are lifted by this request too.
    for (const { item, result } of parked) {
      const row = byId.get(item.lessonId)!;
      written.push(result);
      stood.set(result.id, { dayOfWeek: row.dayOfWeek, startMinutes: minutes(row.startTime), endMinutes: minutes(row.endTime) });
    }
    if (written.length > 0) taken = [...taken, ...(await rastBeforeWarnings(tx, user, yearId, written, stood))];

    // The judge's own statements of the lunch and of the day cap give way to these, which are of the finished week; each is said on a lesson that stands on its day (a card's on its first).
    const holding = (warnings: readonly LessonWarning[]): LessonWarning[] =>
      warnings.filter((warning) => (lunchWorld === null || warning.code !== LUNCH_BREAK_TAKEN) && (cap === null || warning.code !== DAY_CAP_PASSED));
    // A set-aside lesson landed nowhere, whatever it was asked to do: it is matched on the day it left.
    const takenBy = lessonsToSayBy([...outcome.applied, ...parked.map(({ item }) => ({ item: { ...item, patch: {} } }))], byId, taken);

    // As a hand edit is told (parked-clashes.ts), asked once for the request and not lesson by lesson: published rows that moved in Direkt may stand on those of a lesson parked by hand. Said on
    // the lesson that stands there, each on its own row with its own days; a card's on the card.
    const metBy = new Map<string, ParkedRowsWarning[]>();
    if (mode !== 'DRAFT' && told.length > 0) {
      // A part an Ångra merged away (mergeInto) has given its rows to the lesson it was cut from: that lesson is asked.
      const mergedInto = new Map(outcome.applied.flatMap(({ item }) => (item.mergeInto === undefined ? [] : [[item.lessonId, item.mergeInto] as const])));
      /** The row of the answer that wrote a lesson; the first, should none say it did. */
      const rowOf = (movedLessonId: string): number =>
        Math.max(0, outcome.applied.findIndex(({ item, result }) => (item.card ? (result as CardWrite | null)?.moved.lessons.some((lesson) => lesson.id === movedLessonId) : (result as CutWrite | null)?.id === movedLessonId || item.mergeInto === movedLessonId)));
      for (const { movedLessonId, warning } of await parkedRowsMet(tx, user, { academicYearId: yearId, movedLessonIds: told.map((lesson) => mergedInto.get(lesson.id) ?? lesson.id), rowOf })) {
        const at = outcome.applied[rowOf(movedLessonId)];
        if (at) metBy.set(at.item.lessonId, [...(metBy.get(at.item.lessonId) ?? []), warning]);
      }
    }

    const lessons: MassEditLessonOutcome[] = [
      ...outcome.applied.flatMap(({ item, result }): MassEditLessonOutcome[] => {
        if (!item.card) {
          const own = result as UpdateMasterLessonResult | null;
          const left = leavingBlock.get(item.lessonId);
          const warnings = [
            ...holding(own?.warnings ?? []),
            ...(takenBy.get(item.lessonId) ?? []),
            ...(metBy.get(item.lessonId) ?? []),
            ...(left !== undefined && !(own?.warnings ?? []).some((warning) => warning.code === BLOCK_SPLIT) ? [{ code: BLOCK_SPLIT, params: { block: left } } as const] : []),
          ];
          return [
            {
              lessonId: item.lessonId,
              status: 'APPLIED',
              ...(warnings.length > 0 ? { warnings } : {}),
              ...(own?.lockedByMove ? { lockedByMove: true as const } : {}),
            },
          ];
        }
        // A card: what its move says is said once, on its first lesson, and the lock on each of the lessons it locked.
        const moved = (result as CardWrite | null)?.moved;
        const cardWarnings = [...holding(moved?.warnings ?? []), ...item.card.members.flatMap((lessonId) => takenBy.get(lessonId) ?? []), ...(metBy.get(item.lessonId) ?? [])];
        const locked = new Set(moved?.lockedLessonIds ?? []);
        return item.card.members.map((lessonId, index): MassEditLessonOutcome => ({
          lessonId,
          status: 'APPLIED',
          card: true,
          ...(index === 0 && cardWarnings.length > 0 ? { warnings: cardWarnings } : {}),
          ...(locked.has(lessonId) ? { lockedByMove: true as const } : {}),
          ...(index === 0 && locked.size > 0 ? { lockedLessonIds: [...locked] } : {}),
          ...(index === 0 && moved?.followed.length ? { followedLessonIds: moved.followed } : {}),
        }));
      }),
      ...outcome.refused.flatMap(({ item, refusal }): MassEditLessonOutcome[] =>
        membersOf(item).map((lessonId): MassEditLessonOutcome => ({
          lessonId,
          status: parked.some((entry) => entry.item.lessonId === lessonId) ? 'PARKED' : 'REFUSED',
          code: refusal.code,
          message: ring.has(item.lessonId) ? `${refusal.message} ${MASS_EDIT_RING_SENTENCE}`.trim() : refusal.message,
          reasons: refusal.reasons,
          ...(refusal.params ? { params: refusal.params } : {}),
          ...(ring.has(item.lessonId) ? { ring: true as const } : {}),
          ...(item.card ? { card: true as const } : {}),
          // A rast that lost its lesson to a set-aside one, where no applied lesson can say it.
          ...(takenBy.has(lessonId) ? { warnings: takenBy.get(lessonId)! } : {}),
        })),
      ),
    ].sort((a, b) => order.get(a.lessonId)! - order.get(b.lessonId)!);
    const lessonsOf = (entries: ReadonlyArray<{ item: Item }>): number => entries.reduce((sum, entry) => sum + membersOf(entry.item).length, 0);

    const result: MassEditResult = {
      dryRun,
      onClash,
      told: people,
      versionId: version?.id ?? null,
      going: lessonsOf(outcome.applied),
      clashing: lessonsOf(outcome.refused),
      parked: parked.length,
      ...(asked ? { noLongerClashing: [...asked].filter((lessonId) => byId.has(lessonId) && !refusedIds.includes(lessonId)) } : {}),
      lessons,
      undo: dryRun ? [] : this.undoOf(byId, exemptions, outcome.applied, parked),
    };

    // A question writes nothing that stays.
    if (dryRun) throw new RolledBackWithResult({ ...result, versionId: null });
    // Told to cancel, and a lesson cannot go: nothing is written, and the two numbers say how many each (going may be none).
    if (outcome.refused.length > 0 && onClash === 'CANCEL') throw clashesOf(outcome, dto.items.length, order, ring, new Set(rows.filter((row) => row.isParked).map((row) => row.id)));
    // Set aside what was refused for a clash only (MASTER_LESSON_REFUSED): a lesson somebody has changed since the page read it, and a lesson Generera wrote from a
    // förläggning, are not "in the way", and are left as they are and said.
    // Nothing written, nothing kept: a request that changed no lesson keeps no version of nothing.
    if (outcome.applied.length === 0 && parked.length === 0) throw new RolledBackWithResult({ ...result, versionId: null });
    // The same request again (a double click, two tabs): every lesson that goes already stands as asked, so nothing was written and nothing is kept, no version and no line of the log (g563 L-1).
    // (A card is a card because it moves, so its first lesson does not stand as asked: it is not among these.)
    if (parked.length === 0 && outcome.applied.every((entry) => standsAsAsked(byId.get(entry.item.lessonId)!, entry.item.patch))) {
      throw new RolledBackWithResult({ ...result, versionId: null, undo: [] });
    }
    return result;
  }

  /**
   * One lesson of the request that is no card: written as a PATCH of it, or, from a week, cut there and written on the part from it (a lesson that stands as asked
   * already is not cut), or, undoing that, written back and put together with the lesson it was cut from.
   */
  private async writeLesson(tx: PrismaClient, item: Item, row: Row, from: string | undefined, user: AuthenticatedUser, told: MasterLessonResult[], options: LessonWriteOptions): Promise<CutWrite> {
    if (item.mergeInto !== undefined) {
      const written = await this.masters.updateIn(tx, item.lessonId, item.patch, user, told, options);
      await this.splits.mergeIn(tx, { firstId: item.mergeInto, secondId: item.lessonId }, user);
      return written;
    }
    if (from === undefined || standsAsAsked(row, item.patch)) return this.masters.updateIn(tx, item.lessonId, item.patch, user, told, options);
    const cut = await this.splits.splitIn(tx, item.lessonId, { from }, user, true);
    // A change from a week is locked and somebody's, as in Justera lektion (g684 F3): the next Generera leaves it.
    const written = await this.splits.changePart(tx, cut.middle.id, item.patch, row.isLocked, user, told, options);
    if (cut.before === null) return written;
    // Said now that the cut stands: a lesson whose change is refused is rolled back to its savepoint, and the part it made is nowhere (g685 F5).
    this.splits.announce(tx, requireSchoolId(user), [item.lessonId, cut.middle.id]);
    return { ...written, cutFrom: item.lessonId };
  }

  /**
   * The 409 of a write whose question no longer holds (g553): lessons that the question said go clash now. It says the new numbers and the names (five at most, once each, under 200 characters
   * as every param is) and that nothing was written, and asks for a new question.
   */
  private async answerChanged(
    tx: PrismaClient,
    outcome: { applied: ReadonlyArray<{ item: Item }>; refused: ReadonlyArray<{ item: Item }> },
    total: number,
    surprising: readonly string[],
    order: ReadonlyMap<string, number>,
    what: 'CLASH' | 'SET_ASIDE' = 'CLASH',
  ): Promise<ConflictException> {
    const ids = [...surprising].sort((a, b) => order.get(a)! - order.get(b)!).slice(0, 5);
    const found = await tx.masterLesson.findMany({ where: { id: { in: ids } }, select: { id: true, dayOfWeek: true, startTime: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } } });
    // Subject and class, and the day and the clock, so that two lessons of one class and subject can be told apart (g563 L-2).
    const label = new Map(found.map((lesson) => [lesson.id, `${lesson.subject.name} ${lesson.studentGroup.name} ${DAY_NAMES[lesson.dayOfWeek - 1] ?? ''} ${clockOf(minutes(lesson.startTime))}`.replace(/\s+/g, ' ').trim()]));
    let names = '';
    for (const id of ids) {
      const next = names === '' ? label.get(id) ?? '?' : `${names}, ${label.get(id) ?? '?'}`;
      if (next.length > 190) break;
      names = next;
    }
    const lessonsOf = (entries: ReadonlyArray<{ item: Item }>): number => entries.reduce((sum, entry) => sum + membersOf(entry.item).length, 0);
    const going = lessonsOf(outcome.applied);
    const clashing = lessonsOf(outcome.refused);
    const many = surprising.length === 1 ? 'En lektion' : `${surprising.length} lektioner`;
    const which = what === 'CLASH' ? `${many} som gick krockar nu` : `${many} som skulle stå kvar skulle nu ställas undan`;
    return new ConflictException({
      message: `Sedan du prövade har schemat ändrats: ${going} av ${total} lektioner går nu och ${clashing} krockar. ${which}${names === '' ? '' : `: ${names}`}. Ingenting ändrades. Pröva igen.`,
      code: MASS_EDIT_ANSWER_CHANGED,
      params: { going, clashing, newClashing: surprising.length, lessonIds: ids.join(','), names },
    });
  }

  /**
   * The cards a selection holds whole (g535 L-7), by the first lesson of each in the order of the request. A card is the lessons of one parallel block that stand together in one
   * slot (the day, the clock and the weeks), a lesson of each of its posts; it is whole in the selection when every lesson of the block that stands there is among the lessons
   * named (and the lessons an undo says it leaves behind: `card.leave`), they are all changed in time alike and in nothing else, and none of them is parked or stands against a rule
   * on purpose (a card's move ends an exemption and has no way to say it again). One lesson is a card when its post is the only one of its block and the block is on another's
   * times, which is when the card move takes it. What is not whole is not a card: its lessons are written one by one, as a hand edit writes one lesson of a block.
   */
  private async cardsOf(tx: PrismaClient, items: readonly MassEditItemDto[], byId: ReadonlyMap<string, Row>): Promise<Map<string, CardInfo>> {
    const eligible = items.filter((item) => {
      const row = byId.get(item.lessonId)!;
      return !row.isParked && onlyTime(item.patch) && targetOf(row, item.patch) !== null && exemptionsOf(row.exemptFrom).length === 0;
    });
    const cards = new Map<string, CardInfo>();
    if (eligible.length === 0) return cards;
    const first = byId.get(eligible[0]!.lessonId)!;
    const posts = await tx.teachingRequirement.findMany({
      where: { academicYearId: first.academicYearId, OR: items.map((item) => ({ studentGroupId: byId.get(item.lessonId)!.studentGroupId, subjectId: byId.get(item.lessonId)!.subjectId })) },
      select: { studentGroupId: true, subjectId: true, blockId: true },
    });
    const blockOf = new Map(posts.map((post) => [`${post.studentGroupId}:${post.subjectId}`, post.blockId]));
    const groups = new Map<string, MassEditItemDto[]>();
    for (const item of eligible) {
      const row = byId.get(item.lessonId)!;
      const blockId = blockOf.get(`${row.studentGroupId}:${row.subjectId}`) ?? null;
      if (blockId === null) continue;
      const key = JSON.stringify([blockId, slotOf(row), targetOf(row, item.patch)]);
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    for (const [key, members] of groups) {
      const blockId = (JSON.parse(key) as [string])[0];
      const leader = byId.get(members[0]!.lessonId)!;
      const posted = members.map((item) => `${byId.get(item.lessonId)!.studentGroupId}:${byId.get(item.lessonId)!.subjectId}`);
      if (new Set(posted).size !== posted.length) continue;
      const says = members.flatMap((item) => (item.card ? [item.card] : []));
      if (says.length > 1) throw new BadRequestException({ message: 'items: only one lesson of a card says how the card is undone.', code: REQUEST_NOT_VALID, params: { reason: 'UNDO_ONE_LESSON_PER_CARD' } });
      const left = new Set((says[0]?.leave ?? []).map((lesson) => lesson.id));
      const named = new Set(members.map((item) => item.lessonId));
      const block = await readLessonBlock(tx, leader);
      if (!block) continue;
      const origin = slotOf(leader);
      if (block.siblings.some((sibling) => sameSlot(sibling, origin) && !named.has(sibling.id) && !left.has(sibling.id))) continue;
      if (members.length === 1) {
        // A card of one lesson is a post alone in its block on another's times (the card move takes the other block's lesson along); any other lesson alone is no card.
        if (block.otherPosts > 0) continue;
        const linked = await tx.teachingBlock.findUnique({ where: { id: blockId }, select: { sameTimesAsBlockId: true, sameTimes: { select: { id: true } } } });
        if ((linked?.sameTimesAsBlockId ?? linked?.sameTimes[0]?.id ?? null) === null) continue;
      }
      cards.set(members[0]!.lessonId, { blockId, members: members.map((item) => item.lessonId), patches: members.map((item) => item.patch), extras: says[0], followNamed: false });
    }
    // A card takes the block on its times along (moveBlockCard's `follow`). When that block's lessons stand there and are named in the selection too, they are moved as the selection
    // says and the card takes nothing: the card of one half would carry the other to its place, and the half written after it carry it back.
    for (const card of cards.values()) {
      const origin = byId.get(card.members[0]!)!;
      const keyOf = (row: Row) => `${row.studentGroupId}:${row.subjectId}`;
      const beside = items
        .map((item) => byId.get(item.lessonId)!)
        .filter((row) => !card.members.includes(row.id) && !row.isParked && row.dayOfWeek === origin.dayOfWeek && hhmm(row.startTime) === hhmm(origin.startTime) && hhmm(row.endTime) === hhmm(origin.endTime))
        .filter((row) => (blockOf.get(keyOf(row)) ?? null) !== null && blockOf.get(keyOf(row)) !== card.blockId);
      if (beside.length === 0) continue;
      const linked = await tx.teachingBlock.findUnique({ where: { id: card.blockId }, select: { sameTimesAsBlockId: true, sameTimes: { select: { id: true } } } });
      const linkedId = linked?.sameTimesAsBlockId ?? linked?.sameTimes[0]?.id ?? null;
      card.followNamed = linkedId !== null && beside.some((row) => blockOf.get(keyOf(row)) === linkedId);
    }
    return cards;
  }

  /**
   * One card's write: the lessons held to what the page saw of them (the card move holds them to standing together, and not to the rest), the card moved as the card it is, and
   * then the lock taken off the lessons an undo says the move had put it on.
   */
  private async writeCard(tx: PrismaClient, item: Item, card: CardInfo, user: AuthenticatedUser, told: MasterLessonResult[]): Promise<CardWrite> {
    const to = item.to!;
    const clock = (total: number) => `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    const target = { dayOfWeek: to.dayOfWeek, startTime: clock(to.startMinutes), endTime: clock(to.endMinutes) };
    if (card.patches.some((patch) => patch.expected !== undefined)) {
      const stored = await tx.masterLesson.findMany({
        where: { id: { in: card.members } },
        select: {
          id: true,
          dayOfWeek: true,
          startTime: true,
          endTime: true,
          roomId: true,
          teacherId: true,
          coTeacherId: true,
          isLocked: true,
          isParked: true,
          recurrence: true,
          startDate: true,
          endDate: true,
          exemptFrom: true,
          extraGroups: { select: { studentGroupId: true } },
          participants: { select: { studentId: true } },
        },
      });
      const changed = new Set<string>();
      card.members.forEach((lessonId, index) => {
        const expected = card.patches[index]!.expected;
        const lesson = stored.find((entry) => entry.id === lessonId);
        if (expected && lesson) for (const field of changedSince(lesson, expected, target)) changed.add(field);
      });
      if (changed.size > 0) throw lessonChanged([...changed]);
    }
    const propagate = card.patches.find((patch) => patch.propagate !== undefined)?.propagate;
    const moved = await this.masters.moveBlockCardIn(
      tx,
      {
        lessonIds: card.members,
        ...target,
        ...(propagate !== undefined ? { propagate } : {}),
        // What an undo says it took along is what it takes; else the block on the card's times goes with it, unless the selection moves that block itself.
        ...(card.extras?.follow ? { follow: card.extras.follow } : card.followNamed ? { follow: [] } : {}),
        ...(card.extras?.leave ? { leave: card.extras.leave } : {}),
      },
      user,
      told,
      undefined,
      { rastByCaller: true, parkedByCaller: true },
    );
    let unlocked: string[] = [];
    if (card.extras?.unlock && card.extras.unlock.length > 0) {
      try {
        unlocked = (await this.masters.lockBlockIn(tx, { blockId: card.blockId, isLocked: false, lessonIds: card.extras.unlock }, user)).lessonIds;
      } catch (error) {
        // A lesson the move had locked that is not one of the block's placed lessons any more (a colleague has set it aside): the card is not as the move left it, and the refusal says
        // which lesson is missing (g545 L-6): "changed by somebody else" says nothing of what to do, and putting the lesson back from Parkering is what makes the undo possible.
        if (error instanceof BadRequestException) {
          const away = await tx.masterLesson.findMany({
            where: { id: { in: card.extras.unlock }, isParked: true },
            select: { id: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } },
          });
          if (away.length > 0) throw cardNotWhole(away.map((lesson) => ({ id: lesson.id, label: `${lesson.subject.name} ${lesson.studentGroup.name}` })));
          throw lessonChanged(['isLocked']);
        }
        throw error;
      }
    }
    return { moved, unlocked };
  }

  /** The request that puts the lessons back: the values they held before, in the reverse order they were written in, each expecting what the change gave it. */
  private undoOf(
    before: ReadonlyMap<string, Row>,
    exemptions: ReadonlyMap<string, readonly ExemptableRule[]>,
    applied: ReadonlyArray<{ item: Item; result: Written }>,
    parked: ReadonlyArray<{ item: Item }>,
  ): MassEditUndoItem[] {
    const steps: MassEditUndoItem[] = [];
    for (const { item, result: written } of applied) {
      if (item.card) {
        // A card is put back as a card (the lessons' own patches find it again, standing whole where the move left it), and what the move took along, let join and locked is said on the first.
        const moved = (written as CardWrite | null)?.moved;
        if (!moved) continue;
        const after = new Map(moved.lessons.map((lesson) => [lesson.id, valuesOf(lesson)]));
        const extras: MassEditCardDto = {
          ...(moved.followed.length > 0 ? { follow: moved.followed } : {}),
          ...(moved.joined.length > 0 ? { leave: moved.joined } : {}),
          ...(moved.lockedLessonIds.length > 0 ? { unlock: moved.lockedLessonIds } : {}),
        };
        item.card.members.forEach((lessonId, index) => {
          const held = valuesOf(before.get(lessonId)!);
          const now = after.get(lessonId)!;
          const patch: Record<string, unknown> = {
            dayOfWeek: held.dayOfWeek,
            startTime: held.startTime,
            endTime: held.endTime,
            expected: { dayOfWeek: now.dayOfWeek, startTime: now.startTime, endTime: now.endTime },
          };
          if (item.card!.patches[index]!.propagate !== undefined) patch['propagate'] = item.card!.patches[index]!.propagate;
          steps.push({ lessonId, patch: patch as MassEditPatchDto, ...(index === 0 && Object.keys(extras).length > 0 ? { card: extras } : {}) });
        });
        continue;
      }
      const result = written as CutWrite | null;
      const row = before.get(item.lessonId)!;
      const held = valuesOf(row);
      const now = result ? valuesOf(result) : null;
      // The fields the change named, and the lock the write put on a lesson it moved (a lesson that was not locked and is now: Ångra takes it off again). A lesson the change
      // set aside is put back as one is lifted off the tray: where it stood, in its room and with the lock it had (g553).
      const settingAside = item.patch.isParked === true && !row.isParked;
      const fields = RESTORED.filter(
        (field) => item.patch[field] !== undefined || (field === 'isLocked' && now !== null && now.isLocked !== held.isLocked) || (settingAside && (PUT_BACK as readonly Restored[]).includes(field)),
      );
      const patch: Record<string, unknown> = Object.fromEntries(fields.map((field) => [field, held[field]]));
      if (item.patch.propagate !== undefined) patch['propagate'] = item.patch.propagate;
      const expected: Record<string, unknown> | null = now ? Object.fromEntries(fields.map((field) => [field, now[field]])) : null;
      // The exemption the lesson stood with, which a move ends: said again, so that the undo is judged as the lesson was. And one the request gave is taken back.
      const heldRules = exemptions.get(item.lessonId) ?? [];
      const nowRules = result ? exemptionsOf(result.exemptFrom) : null;
      if (nowRules !== null && (item.patch.exempt !== undefined || heldRules.join() !== nowRules.join())) {
        patch['exempt'] = heldRules;
        if (expected) expected['exempt'] = nowRules;
      }
      if (expected) patch['expected'] = expected;
      // From a week: the teacher goes back on the part from it, and the part is put together with the lesson again.
      steps.push(result?.cutFrom !== undefined ? { lessonId: result.id, patch: patch as MassEditPatchDto, mergeInto: result.cutFrom } : { lessonId: item.lessonId, patch: patch as MassEditPatchDto });
    }
    for (const { item } of parked) {
      const row = before.get(item.lessonId)!;
      const held = valuesOf(row);
      // Put back where it stood: UN-parking is a placement, judged against the day and the time sent with it. Setting a lesson aside ends its exemption, so it is said again.
      const rules = exemptions.get(item.lessonId) ?? [];
      steps.push({
        lessonId: item.lessonId,
        patch: {
          isParked: false,
          dayOfWeek: held.dayOfWeek as number,
          startTime: held.startTime as string,
          endTime: held.endTime as string,
          roomId: held.roomId as string | null,
          // The lock the lesson had: setting a lesson aside leaves it, and lifting it off the tray would lock a lesson that was not (g553). `expected` holds the undo to it, so that a lock a
          // colleague has put on or taken off since is not written over.
          isLocked: held.isLocked as boolean,
          ...(rules.length > 0 ? { exempt: [...rules] } : {}),
          expected: { isParked: true, isLocked: held.isLocked as boolean, ...(rules.length > 0 ? { exempt: [] } : {}) },
        },
      });
    }
    return steps.reverse();
  }
}
