import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { PrismaClient, Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { weeksCanOverlap } from './lesson-recurrence';
import { meetOnlyInClosedWeeks, readClosedWeeks } from './school-weeks';
import type { LessonRecurrence } from '@prisma/client';
import { RealtimeService } from '../realtime/realtime.service';
import { insertInPieces } from '../common/insert-pieces';
import { requireSchoolId } from '../common/utils/request-context';
import { claimYearPublication, enterGrundschemaWrite } from '../publication/publish-mode';
import { requireDirectReachAnswered } from '../publication/direct-reach';
import { lockYearForGrundschemaEdit, lockYearsOfLessonsForGrundschemaEdit } from '../optimization/regeneration-lock';
import { propagateTemplateChange, reconcilableLessons, type LostDayOperation } from './propagate-template';
import { holdRowsOfLessons } from './hold-lesson-rows';
import { tellFamilies } from './restore-calendar';
import { taughtChange, tellTeachers, type TaughtChange } from './teacher-notices';
import { noteTrayRows, takeTrayRowsOfUndo, trayWeeksOf, type TrayWeeks } from './tray-rows';
import { NotificationsService } from '../notifications/notifications.service';
import { parseTimeString } from '../common/utils/time';
import type { CreateMasterLessonDto } from './dto/create-master-lesson.dto';
import type { ExpectedLessonDto, UpdateMasterLessonDto } from './dto/update-master-lesson.dto';
import type { LockBlockDto, MoveBlockCardDto } from './dto/block-card.dto';
import { lessonQualificationFindings } from '../staffing/staffing-enforcement';
import {
  settleFindings,
  type StaffingRole,
  type StaffingWarning,
} from '../staffing/staffing-checks';
import { constraintsOfYear } from '../staffing/duty-slot-year';
import {
  countHomePupils,
  readHomeClassesOf,
  readHomePupils,
  rostersOfYear,
  SETTLED_CURRENT,
  type RosterBasis,
} from '../year-rollover/projected-rosters';
import {
  distributionBreaches,
  distributionWarning,
  effectiveDistribution,
  hasDistributionRule,
  type DistributionWarning,
} from '../common/subject-distribution';
import { classesAnswered } from '../common/lesson-posts';
import { requirementName } from '../common/requirement-name';
import { isRowId, rowsBeside, YEAR_PLACEMENT_COUNTS, type PlacedRows } from '../common/placement-locks';
import { roomWarning, type RoomWarning } from './room-warning';
import { roomRefusalOf, roomWasAllowed, type RoomRefusalKnown } from '../board-tray/lay-room';
import { BLOCK_SPLIT, blockMoveOf, lessonMayHaveBlock, readLessonBlock, sameSlot, type BlockSlot } from './block-lessons';
import { isWriteConflict, writeConflict } from '../common/utils/prisma-errors';
import { groupsOfPupils, halfPairs, type GroupHalf } from '../common/class-halves';
import { crowdedWith } from '../common/shared-rooms';
import { readSharedMode, readSharedSeats } from '../common/shared-rooms.reader';
import {
  keptByOf,
  keysShare,
  leavesLesson,
  lessonPupils,
  pupilKeysOf,
  replacedPupils,
  replacedSubjectOf,
  replacementsOf,
  replacingBySubject,
  replacingGroupsOfNamed,
} from '../common/replacing-groups';
import {
  hasTeacherDayRule,
  teacherDayBreaches,
  type TeacherDayBreach,
  type TeacherDayRule,
} from '../common/teacher-day';
import { holdsTeacherDay } from '../common/week-rules';
import { noteRuledWrite, noteSchoolAsksBefore } from './ruled-writes';
import { readsHr } from '../staffing/hr-visibility';
import { recordRead } from '../access-log/access-log';
import { EMPTY_SITE_MAP, hasTravel, readSiteMap, type SiteMap } from '../common/site-travel';
import { travelWalksOf, type FoundWalk, type TravelDayLesson, type TravelWarning } from './travel-warnings';
import { shareBreaches, shareWarning, type ShareWarning } from './share-warnings';
import { HandoverHistory } from '../teacher-handover/handover-history';
import { readHandoverEntries } from '../teacher-handover/handover-history.read';
import { storedSharesOf } from '../resources/requirement-shares';
import { dayRuleWarningsOf, type DayRuleWarning } from './day-rules-judge';
import { rastBeforeWarnings } from '../swaps/week-rules-of-a-write';
import { parkedRowsWarnings, type ParkedRowsWarning } from '../publication/parked-clashes';
import { weeksWithRows } from './week-placements';
import { gradeNumberingOf, judgeLessons, lunchWarningsOf, placementChanged, type JudgedCandidate, type LessonJudgement, type LunchWarning, type MoveJudgement } from './lesson-judge';
import { readRowsOfYear, readsOfTransaction } from './lunch-break-reads';
import { exemptionsOf, keepExemptions, type ExemptableRule } from './lesson-exemption';
import { audienceChanged, audienceRecipients, audienceUnderLock, rewriteAudience, type Audience } from './lesson-audience';
import { lessonRefusalText, lessonRefusedConflict } from './lesson-refusal';
import { changedSince, lessonChanged, type LessonAsStored } from './lesson-expectation';
import type { JudgeLessonsDto } from './dto/judge-lessons.dto';
import { marginPastTheDay, nearTheDaysEdge } from '../swaps/changeover';
import { DAY_END_MINUTES, minutesOf } from '../common/solver-grid';
import { teacherTimesBreaches, teacherTimesOf, type ClosedTime, type TeacherTimesBreach, type TeacherTimesRule } from '../common/teacher-times';
import { readOtherSchoolHolds } from '../optimization/other-school-holds';
import { ConflictReads } from './conflict-reads';
import { batchOf, type StoredLesson, type WriteBatch } from './write-batch';
import { ACADEMIC_YEAR_NOT_FOUND, BLOCK_NOT_FOUND, DATE_RANGE_ORDER, EXEMPT_NEEDS_LOCK, EXEMPT_NOT_FOR_PLACED, EXEMPT_NOT_FOR_TRAY, LESSON_NOT_FOUND, REQUEST_NOT_VALID, TIME_ORDER } from '../common/problems';

/** A lesson as a change of teacher would leave it, for the walks between buildings. */
export interface LessonAsItWouldStand {
  id: string;
  academicYearId: string;
  dayOfWeek: number;
  roomId: string | null;
  isParked: boolean;
  teacherId: string | null;
  coTeacherId: string | null;
  startDate: Date | null;
}

export interface MasterLessonConflict {
  /** DAY: the pupils' minutes or the corridor cross the engine's day (marginPastTheDay). It names no other lesson, carries `corridorMinutes`, and is said only to a writer of the grid. */
  kind: 'TEACHER' | 'ROOM' | 'GROUP' | 'AVAILABILITY' | 'DAY';
  message: string;
  /** The other master lesson involved, when applicable. */
  masterLessonId?: string;
  /**
   * Set (to the minutes) when the corridor between two lessons alone made the hit (changeover.ts, F1): the two do not overlap, their pupils' ombyte and dusch do not meet, and they stand closer
   * than the ramtid's `changeoverMinutes`. `kind` is then whose minutes it is: the teacher's, the room's or the class's (and its pupils'). The judge says it as a reason of its own (CHANGEOVER).
   */
  corridorMinutes?: number;
  /**
   * Set (to the minutes) when the pupils' ombyte and dusch alone made a GROUP hit: the two lessons share no minute, and the pupils need this many between them (what the earlier one's
   * pupils need after it and the later one's before it, the sum the test widens each side by). The judge sends it flat as `minutes` (g462 L-7), so that the sentence can say it.
   */
  pupilMinutes?: number;
}

/**
 * Minutes the PUPILS of a lesson are occupied outside it: ombyte before
 * idrotten, dusch and ombyte after. Written on the TeachingRequirement, so it is
 * said once per (class, subject) and read here per lesson — over every class
 * attending that lesson, widest wins, which `widestBufferOf` argues.
 *
 * It blocks the children and nothing else. The teacher and the room arms of the
 * clash check keep the exact half-open test — see findConflicts, which states
 * why.
 */
interface PupilBuffer {
  minutesBefore: number;
  minutesAfter: number;
}

/** The timplanspost behind a lesson, with its subject's default and both names. */
interface DistributionPost {
  ownDistribution: boolean;
  maxLessonsPerDay: number | null;
  minDaysBetween: number | null;
  subjectMaxLessonsPerDay: number | null;
  subjectMinDaysBetween: number | null;
  subjectName: string;
  groupName: string | null;
  /**
   * Delade lektioner (shareWarnings): the post's own figures, and whether it
   * has a share at all, read in the same statement — a post with none asks
   * nothing more.
   */
  id: string;
  teacherId: string | null;
  coTeacherId: string | null;
  lessonsPerWeek: number;
  minutesPerLesson: number;
  lessonLengths: number[];
  shared: boolean;
  /** Överlämningen: whether the post has changed hands, read in the same statement (handover-history.ts). */
  handedOver: boolean;
}

/** A lesson as postOf finds its timplanspost: by the post's own key. */
interface PostLesson {
  id: string;
  academicYearId: string;
  studentGroupId: string;
  subjectId: string;
  isParked: boolean;
  /** The extra classes that sit it: it is a lesson of their posts in the subject too (lesson-posts.ts). */
  extraGroups: ReadonlyArray<{ studentGroupId: string }>;
}

/** A class that sits a lesson, with its post in the lesson's subject, or null where it has none. */
interface ClassPost {
  studentGroupId: string;
  post: DistributionPost | null;
}

/** What the clash rule reads of a lesson of the day it holds a candidate against. */
const DAY_LESSON_SELECT = {
  id: true,
  teacherId: true,
  coTeacherId: true,
  roomId: true,
  studentGroupId: true,
  // The other half of the key its own pupil buffer is found by; the name
  // beside it is for the message, and the id is for the lookup.
  subjectId: true,
  startTime: true,
  endTime: true,
  recurrence: true,
  startDate: true,
  endDate: true,
  subject: { select: { name: true } },
  extraGroups: { select: { studentGroupId: true } },
  participants: { select: { studentId: true } },
} as const;

/** The förläggningar of a weekday that a candidate is held against beside its lessons (common/placement-locks.ts rowsBeside), as lessons standing where each row says. None without rows. */
function rowLessonsOf(placed: PlacedRows | undefined, dayOfWeek: number, candidateId: string | null, sameDay: readonly DayLesson[]): DayLesson[] {
  if (placed === undefined || placed.placements.length === 0) return [];
  const day = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);
  const standing = sameDay.map((other) => ({
    id: other.id,
    dayOfWeek,
    startMinutes: toMinutes(other.startTime),
    endMinutes: toMinutes(other.endTime),
    recurrence: other.recurrence,
    startDate: day(other.startDate),
    endDate: day(other.endDate),
    teacherId: other.teacherId,
    coTeacherId: other.coTeacherId,
    roomId: other.roomId,
  }));
  const clock = (minutes: number): Date => new Date(Date.UTC(1970, 0, 1, 0, minutes));
  const dateOf = (value: string | null | undefined): Date | null => (value ? new Date(`${value}T00:00:00.000Z`) : null);
  return rowsBeside(placed, dayOfWeek, candidateId, standing).map((row) => ({
    id: row.id,
    teacherId: row.teacherId ?? null,
    coTeacherId: row.coTeacherId ?? null,
    roomId: row.roomId ?? null,
    studentGroupId: row.groupIds[0]!,
    subjectId: row.subjectId!,
    startTime: clock(row.startMinutes),
    endTime: clock(row.endMinutes),
    recurrence: row.window?.recurrence ?? 'ALL_WEEKS',
    startDate: dateOf(row.window?.startDate),
    endDate: dateOf(row.window?.endDate),
    subject: { name: row.subjectName ?? '' },
    extraGroups: [],
    participants: [],
  }));
}

/** What a lesson nobody wrote a number for occupies outside itself: nothing. */
const NO_BUFFER: PupilBuffer = { minutesBefore: 0, minutesAfter: 0 };

/** The key under which a transaction keeps the lessons it is to tell the staff room of when it has committed (PrismaService.commitLocal). */
const ANNOUNCED = {};

/**
 * Whether the school can hold a Lärarens dag rule at all: a cap on some
 * teacher's work rule, a day limit or a limit for teaching in a row
 * (Sammanhängande undervisning) on some post of the lesson's year. From counts
 * a read the edit already makes carries (teacherDayCounts).
 */
interface TeacherDayGate {
  caps: boolean;
  posts: boolean;
}

/** An edited lesson as Lärarens dag asks about it: who teaches it, after the edit. */
interface TeacherDayLesson {
  id: string;
  teacherId: string | null;
  coTeacherId: string | null;
  /**
   * What it is called (requirementName), when the edit has read that already,
   * as a block card has; absent, it is read once a warning names the lesson.
   */
  requirement?: string;
}

export interface MasterLessonResult {
  id: string;
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  roomId: string | null;
  teacherId: string | null;
  coTeacherId: string | null;
  isLocked: boolean;
  /** Set aside on the tray; occupies nothing until put back. */
  isParked: boolean;
  recurrence: LessonRecurrence;
  /** YYYY-MM-DD, or null for "the academic year's own boundary". */
  startDate: string | null;
  endDate: string | null;
  extraGroupIds: string[];
  studentIds: string[];
  /**
   * The rules of the board the lesson stands against on purpose, by name (Undantag med flit): `FRAME`, `LUNCH`. Said only when it has any, so a
   * lesson without one is the object it was before the column. It is for the time it was given for (MasterLessons_exemption_ends).
   */
  exemptFrom?: string[];
}

/**
 * A hand edit that moved one member of a parallel block away from the others:
 * the block is split, and the lesson is the school's (block-lessons.ts).
 */
export interface BlockSplitWarning {
  code: typeof BLOCK_SPLIT;
  params: { block: string };
}

/**
 * A lesson stood against a rule of the board on purpose (Undantag med flit), and this edit ended it: the time it was given for is no
 * more, or the lock it rests on is off, or the lesson went to the tray. `rules` are the names, comma-joined (flat params).
 */
export interface ExemptionEndedWarning {
  code: typeof EXEMPTION_ENDED;
  params: { rules: string };
}

/**
 * Coming passes the change left with no teacher at all: a day's decision about a teacher's absence keeps the new one off them
 * (lesson-teacher-rows.ts), and the cover board shows them as needing cover.
 */
export interface PassesLeftOpenWarning {
  code: 'TEACHER_AWAY_PASSES_OPEN';
  params: { count: number };
}

/** Which of the lesson's two teachers a Lärarens dag warning is about. */
export type TeacherDayRole = 'LEAD' | 'CO_TEACHER';

/**
 * A hand edit that leaves a teacher's day longer than their cap, a stretch of
 * their teaching longer than their post's limit for teaching in a row, or
 * their week on more days than their post allows (Lärarens dag,
 * common/teacher-day.ts; Sammanhängande undervisning, common/stretch.ts).
 *
 * THE PARAMS NAME A LESSON AND A ROLE, NEVER A PERSON, as every warning here
 * does: `requirement` is the edited lesson the teacher is on, called what the
 * ämnesfördelning's warning calls it ('Idrott för 7A', requirementName), and
 * `role` what the teacher is on it; the page knows who leads that lesson and
 * who is its medlärare. On a block card, whose members each have their own
 * teachers, the lesson is what tells one member's teacher from another's —
 * two leads over their caps would otherwise be two sentences about
 * "läraren", and two days limits hidden from the reader one sentence twice.
 * The cap is the work rule's, which every member of staff reads, so its
 * figures go to every editor. The days AND the limit for teaching in a row
 * are the post's, HR data like the tjänst %: a reader with HR-läs gets the
 * figures (the count and the limit of the days; the day, the longest stretch,
 * the limit and the free time of a stretch), anybody else the verdict alone
 * (TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN, TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN:
 * the lesson and the role, no number and no weekday) — the rule is the same
 * for every reader, and only its wording is not. That a verdict and the grid
 * together let a careful reader narrow the limit down is accepted, as it was
 * for STAFF_TEACHER_OVER_TARGET_HIDDEN (4c65c4b7): a hand edit that silently
 * breaks a rule the next generation refuses would cost more.
 */
export type TeacherDayWarning =
  | {
      code: 'TEACHER_DAY_TOO_LONG';
      params: { role: TeacherDayRole; requirement: string; day: number; minutes: number; cap: number };
    }
  | {
      code: 'TEACHER_CONSECUTIVE_TOO_LONG';
      params: {
        role: TeacherDayRole;
        requirement: string;
        day: number;
        /** The longest stretch the weekday holds in one week, over the limit. */
        minutes: number;
        max: number;
        /** The free time that ends a stretch. */
        breakMinutes: number;
      };
    }
  | { code: 'TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN'; params: { role: TeacherDayRole; requirement: string } }
  | {
      code: 'TEACHER_WEEK_TOO_MANY_DAYS';
      params: { role: TeacherDayRole; requirement: string; days: number; max: number };
    }
  | { code: 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN'; params: { role: TeacherDayRole; requirement: string } }
  /** The work rule's lunch and rest, which every member of staff reads (common/teacher-times.ts). `day` of a rest is the first of the two. */
  | { code: 'TEACHER_LUNCH_TAKEN'; params: { role: TeacherDayRole; requirement: string; day: number; minutes: number } }
  | { code: 'TEACHER_REST_TOO_SHORT'; params: { role: TeacherDayRole; requirement: string; day: number; minutes: number } };

/**
 * Who wrote the lesson: the machine (Ta in) is refused what takes a class's break under either of the rule's questions, and told nothing; a person's own edit is refused what Generera would be
 * and told the rest.
 */
export interface LessonWriteOptions {
  proposal?: boolean;
  /** A change of many lessons counts "Max lektioner per dag" over the finished week itself (mass-edit.service.ts). */
  capByCaller?: boolean;
  /** And asks of the finished week whether a class is left with no lesson before a rast that asks for one (rastBeforeWarnings). */
  rastByCaller?: boolean;
  /** A change of many lessons asks nothing of the parked lessons' rows per lesson (parkedRowsWarnings): a statement each is not its budget's. */
  parkedByCaller?: boolean;
  /**
   * The caller has judged the change of teacher already and holds what that takes (the handover's job, teacher-change-judge.ts with forWrite): nothing is asked of the
   * judge or of the behörighet, and a lesson from a förläggning may change teacher. Only for a change of teacher, and only with `propagate: false`.
   */
  judged?: boolean;
  /** The caller tells the lessons' teachers itself, once for all it writes (a swap that lays a brick): the lessons are put here. The families are told as ever. */
  taughtByCaller?: TaughtChange[];
}

/**
 * What a hand edit is told beside the saved lesson: the staffing policy's WARN
 * about a teacher it put on the lesson, the ämnesfördelning the timplanspost
 * is held to when the edit breaks it, a teacher of a shared post the edit
 * leaves off their share (share-warnings.ts), a parallel block the move
 * split, a teacher's day or week the edit leaves over their rule, and a walk
 * between two sites the edit leaves too little time for (travel-warnings.ts). Each
 * is a code from the engine catalogue and its params, rendered by the page;
 * none is a refusal.
 */
export type LessonWarning =
  | ExemptionEndedWarning
  | RoomWarning
  | StaffingWarning
  | DistributionWarning
  | ShareWarning
  | BlockSplitWarning
  | PassesLeftOpenWarning
  | TeacherDayWarning
  | TravelWarning
  | LunchWarning
  | DayRuleWarning
  | ParkedRowsWarning;

export interface CreateMasterLessonResult extends MasterLessonResult {
  /**
   * The ämnesfördelning the new lesson breaks, then its teachers' days and
   * weeks it leaves over their rule; empty when it breaks none.
   */
  warnings: LessonWarning[];
}

export interface UpdateMasterLessonResult extends MasterLessonResult {
  /**
   * S2b: on the request that lifts a lesson from the tray (the hand edit's own, not a write inside another's transaction): the weeks it had rows in the calendar. The
   * board's Ångra sends them back (UpdateMasterLessonDto.trayWeeks).
   */
  trayWeeks?: TrayWeeks[];
  /** Future calendar lessons that were moved along with the template. */
  propagatedLessons: number;
  /**
   * Future, attendance-free calendar lessons dropped because the template's
   * new weeks no longer cover the date they sat on, or because the day they
   * would move to already holds a row of the lesson that stays (a cancelled or
   * held one: propagate-template.ts, "NO TWIN").
   */
  removedCalendarLessons: number;
  /**
   * Of the removed rows, how many carried something the school had put on that day: a vikarie, a room for the day, a note, a lesson log, a pupil moved there, a decision about
   * a teacher's absence, an open request for a vikarie, or a lesson a klasslärare moved. It goes with the row, and the edit says it (the publication says the same in
   * PUB_DAY_OPS_LOST). 0 when none did. Additive: a page that does not read it says what it said.
   */
  removedWithDayWork: number;
  /**
   * Published lessons whose participants this PATCH changed (E9): the upcoming rows of the lesson that were given its new extra classes or named pupils. 0 when the PATCH
   * changed neither, in a draft (the publication writes them), or with `propagate: false`. Additive: a page that does not read it says what it said.
   */
  audienceLessons: number;
  /**
   * What the staffing policy's WARN mode says about a teacher this PATCH put on
   * the lesson (STAFF_TEACHER_NOT_QUALIFIED only — see update()), the
   * ämnesfördelning the moved lesson breaks (DISTRIBUTION_*), and the
   * teachers' days and weeks it leaves over their rule (TEACHER_DAY_*,
   * TEACHER_WEEK_*). Empty when nothing was found.
   */
  warnings: LessonWarning[];
  /**
   * Låset vid en flytt (E4, beslut 2): this PATCH moved an unlocked lesson (another day, clock or weeks, or back from the tray) and the
   * server locked it, so that the next Generera does not lay it again where the hand edit moved it from. Said only when the server did it, never for
   * a lock the request asked for or a lesson that was locked: the page tells the reader "Flyttad och låst" and gives Lås upp.
   */
  lockedByMove?: true;
}

/** A block card moved as one (moveBlockCard): every member, as written. */
export interface MoveBlockCardResult {
  /** The card's lessons, and the card of a block on the same times that moved with it. */
  lessons: MasterLessonResult[];
  /** Future calendar lessons moved along with the members, summed. */
  propagatedLessons: number;
  removedCalendarLessons: number;
  /** Of the removed rows, how many carried what the school had put on that day (UpdateMasterLessonResult.removedWithDayWork), summed over the members. */
  removedWithDayWork: number;
  /**
   * The ämnesfördelning a member breaks on its new day, and the members'
   * teachers' days and weeks the move leaves over their rule; never a
   * refusal.
   */
  warnings: LessonWarning[];
  /**
   * Lessons of the block that stood where the card landed and stand on it
   * now, with the owner each had before: what an undo leaves behind (`leave`).
   */
  joined: { id: string; isGenerated: boolean }[];
  /** The lessons of a block on the same times that moved with the card: what an undo takes back (`follow`). */
  followed: string[];
  /**
   * Låset vid en flytt (E4, beslut 2): a card moved by hand locks its block whole (every placed lesson of every member, and of a block on the
   * same times), or the next Generera lays it again where it stood and the generation refuses a block with some lessons locked. `lockedLessonIds`
   * are the lessons the move locked (not those locked already, and not a lesson on the tray); `lockedByMove` is said only when there are any, as
   * on a PATCH. To take it back, unlock the block with these ids (lockBlock).
   */
  lockedLessonIds: string[];
  lockedByMove?: true;
}

/** A block locked or unlocked (lockBlock): the lessons whose lock changed. */
export interface LockBlockResult {
  blockId: string;
  isLocked: boolean;
  lessonIds: string[];
  /** The block's lessons on the tray, which no lock reaches: the generation refuses a block while they are there. */
  parked: number;
}

/** The warning `code` of an exemption an edit ended. */
export const EXEMPTION_ENDED = 'EXEMPTION_ENDED';
/** The problem `code` of a card whose lessons no longer stand together. */
export const BLOCK_CARD_STALE = 'BLOCK_CARD_STALE';
/** The problem `code` of lessons that are not one block's card. */
export const NOT_A_BLOCK_CARD = 'NOT_A_BLOCK_CARD';
/** The problem `code` of a first or last day that is not told as `YYYY-MM-DD`. */
export const LESSON_DATE_FORM = 'LESSON_DATE_FORM';

/** A lesson the clash scan holds a candidate against: one of its day, or one moved with it. */
export interface DayLesson {
  id: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  studentGroupId: string;
  subjectId: string;
  startTime: Date;
  endTime: Date;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  subject: { name: string };
  /** The class's name, said by a caller whose lesson the database does not hold (a restore's check), so that a clash names it (lesson-judge.ts namesOf). */
  studentGroup?: { name: string };
  extraGroups: Array<{ studentGroupId: string }>;
  participants: Array<{ studentId: string }>;
}

export interface DeleteMasterLessonResult {
  id: string;
  /** Future, attendance-free calendar lessons that were removed with it. */
  removedCalendarLessons: number;
}

/**
 * Manual adjustments to the master timetable after (or instead of) AI
 * generation. Every change is validated against the rest of the timetable so
 * an admin cannot introduce a double-booking by hand:
 *
 * - the teacher must not teach another lesson in the same slot,
 * - the room must not host another lesson in the same slot,
 * - the student group must not have another lesson in the same slot,
 * - weekly `UNAVAILABLE` constraints for the teacher/room/group must not
 *   cover the slot.
 *
 * On conflict the request fails with 409 and a machine-readable conflict
 * list so the UI can show exactly what collided.
 *
 * Every mutation is recorded in `ScheduleChangeLogs` (append-only audit
 * trail) with a before/after snapshot.
 */
@Injectable()
export class MasterLessonsService {
  private readonly logger = new Logger(MasterLessonsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
  ) {}

  // ---------------------------------------------------------------------
  // Create
  // ---------------------------------------------------------------------

  /**
   * `create` inside a transaction the caller holds: what the tray (Att lägga) lays a brick with, in the same transaction that has checked
   * that the brick is still there to lay (board-tray.service.ts). The body is `create`'s own, so the lesson is judged, logged and announced
   * as every hand edit is.
   */
  createIn(tx: PrismaClient, dto: CreateMasterLessonDto, user: AuthenticatedUser, options?: LessonWriteOptions): Promise<CreateMasterLessonResult> {
    return this.create(dto, user, tx, options);
  }

  /**
   * `update` inside a transaction the caller holds (see createIn). `told`: a caller that writes many lessons in one transaction (Flera på en gång) gives a list and the
   * notice to the classes is not written lesson by lesson: the lesson, as it is after the edit, is put on the list when published lessons moved or went, and the caller
   * tells every person once for all of them (tellOnce).
   */
  updateIn(tx: PrismaClient, id: string, dto: UpdateMasterLessonDto, user: AuthenticatedUser, told?: ToldResult[], options?: LessonWriteOptions): Promise<UpdateMasterLessonResult> {
    return this.update(id, dto, user, tx, told, options);
  }

  /**
   * The notice of the lessons a transaction has changed (updateIn's `told`): SCHEDULE_CHANGED once per person, to the classes with the earliest of the lessons that reached
   * them (restore-calendar.ts) and to the lessons' teachers, before and after (teacher-notices.ts). Returns how many pupils and guardians were told.
   */
  async tellOnce(tx: PrismaClient, schoolId: string, lessons: readonly ToldResult[], actorId: string | undefined): Promise<number> {
    const people = await tellFamilies(tx, this.notifications, schoolId, lessons);
    await tellTeachers(tx, this.notifications, { schoolId, actorId, changes: lessons.map((lesson) => taughtChange(lesson.id, lesson, lesson.taughtBefore)) });
    return people;
  }

  /** The work in the caller's transaction when it holds one, else in a transaction of its own under the caller's row-level security. */
  private inTransaction<T>(user: AuthenticatedUser, held: PrismaClient | undefined, work: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return held ? work(held) : this.prisma.withRls(user, work);
  }

  /**
   * The academic year is looked up under RLS because `schoolId` is taken from
   * it; the subject, group, teachers, room, extra classes and participants are
   * used as they arrived. That is deliberate — each of them is named through a
   * composite (id, schoolId) foreign key, so a lesson carrying this school's
   * `schoolId` cannot name another school's row (20260822130000). RLS is no
   * help here: PostgreSQL runs referential-integrity checks as the referenced
   * table's owner with row security off, so a foreign key to a row the caller
   * cannot even SELECT still validates.
   *
   * A refused reference surfaces as P2003, which the exception filter renders
   * as 400 "references a resource that does not exist" — which is what a
   * foreign id is, from inside the caller's tenant.
   */
  async create(
    dto: CreateMasterLessonDto,
    user: AuthenticatedUser,
    held?: PrismaClient,
    options?: LessonWriteOptions,
  ): Promise<CreateMasterLessonResult> {
    return this.inTransaction(user, held, async (tx) => {
      // A Ta in's transaction keeps what no lesson it writes can change (write-batch.ts); a hand edit has no batch and reads everything as it always did.
      const batch = batchOf(tx);
      const mode = batch ? await batch.once('mode', () => enterGrundschemaWrite(tx, requireSchoolId(user))) : await enterGrundschemaWrite(tx, requireSchoolId(user));
      const teachers = [dto.teacherId ?? null, dto.coTeacherId ?? null];
      const readYear = () =>
        tx.academicYear.findUnique({
          where: { id: dto.academicYearId },
          select: {
            id: true,
            schoolId: true,
            isActive: true,
            predecessorId: true,
            // The numbering the board's rules are read in (lesson-judge.ts), from the statement that reads the year anyway.
            gradeNumbering: true,
            // Lärarens dag: whether the new lesson's teachers have a day limit
            // or a limit for teaching in a row on their post of this year,
            // counted inside this statement (teacherDayWarnings).
            _count: {
              select: {
                teacherEmployments: {
                  where: { userId: { in: teachers.filter((id): id is string => id !== null) }, ...POST_LIMITED },
                },
                ...YEAR_PLACEMENT_COUNTS,
              },
            },
          },
        });
      // A Ta in reads the year once, and which teachers of the year hold a limit of the post once, and counts for each lesson from that: the gate (any of its teachers does) is what the
      // count is for.
      const year = batch
        ? await (async () => {
            const row = await batch.once(`yearRow|${dto.academicYearId}`, () =>
              tx.academicYear.findUnique({
                where: { id: dto.academicYearId },
                select: { id: true, schoolId: true, isActive: true, predecessorId: true, gradeNumbering: true, _count: { select: YEAR_PLACEMENT_COUNTS } },
              }),
            );
            if (!row) return null;
            const limited = await batch.once(`postLimited|${row.id}`, () => tx.teacherEmployment.findMany({ where: { academicYearId: row.id, ...POST_LIMITED }, select: { userId: true } }));
            const own = new Set(teachers.filter((id): id is string => id !== null));
            return { ...row, _count: { ...row._count, teacherEmployments: limited.filter((entry) => own.has(entry.userId)).length } };
          })()
        : await readYear();
      if (!year) {
        throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
      }
      // Beside other edits, never inside a rewrite of the year (an apply, a
      // Generera write, a restore): at most 5 s, then 409 SCHEDULE_BUSY. On
      // the year row-level security has just shown is the caller's, so
      // another school's rewrite is never waited for. A Ta in holds the year's lock exclusive
      // already: the share of it, which waits for nothing then, is not asked for again.
      if (!batch?.exclusive) await lockYearForGrundschemaEdit(tx, year.id);
      // Whose classes these are (projected-rosters.ts), from the flags just
      // read: nothing more is asked of the active year, and a rolled year
      // not yet activated judges pupil clashes on the pupils its activation
      // would place — so next year's grundschema can be laid by hand in
      // spring. A year two steps ahead is refused there (R6).
      const rosters = batch ? await batch.once(`rosters|${year.id}`, () => rostersOfYear(tx, user, year.id, year)) : await rostersOfYear(tx, user, year.id, year);

      const candidate = {
        dayOfWeek: dto.dayOfWeek,
        startMinutes: toMinutes(parseTimeString(dto.startTime)),
        endMinutes: toMinutes(parseTimeString(dto.endTime)),
        teacherId: dto.teacherId ?? null,
        // Both teachers, or a create naming a co-teacher is checked against
        // half the room: _detectConflicts reads candidate.coTeacherId (:476)
        // and would have found undefined on every create.
        coTeacherId: dto.coTeacherId ?? null,
        roomId: dto.roomId ?? null,
        // Deduped before both the conflict scan and the nested create read it.
        // MasterLessonGroups is unique per (lesson, group), so a group named
        // twice fails that insert with a P2002, which HttpExceptionFilter
        // answers with a 409 "same unique identifier already exists" — a
        // harmless payload refused with a conflict that does not exist.
        extraGroupIds: [...new Set(dto.extraGroupIds ?? [])].filter(
          (groupId) => groupId !== dto.studentGroupId,
        ),
        studentIds: dto.studentIds ?? [],
        recurrence: dto.recurrence ?? 'ALL_WEEKS',
        startDate: parseDateOrNull(dto.startDate),
        endDate: parseDateOrNull(dto.endDate),
      };
      if (candidate.startMinutes >= candidate.endMinutes) {
        throw new BadRequestException({ message: 'startTime must be before endTime.', code: TIME_ORDER });
      }
      assertDatesInOrder(candidate.startDate, candidate.endDate);

      // The one judge (lesson-judge.ts): the clash rule, and the board's and the other schools'
      // rules a swap and a förläggning are held to. A new lesson stands nowhere yet, so every rule is asked.
      const [verdict] = await judgeLessons(
        tx,
        this,
        {
          academicYearId: dto.academicYearId,
          schoolId: year.schoolId,
          basis: rosters,
          gradeNumbering: year.gradeNumbering,
          ...placedOfYear(tx, (year._count?.teachingRequirements ?? 0) + (year._count?.teachingBlocks ?? 0), dto.academicYearId, year.schoolId),
        },
        [{ lesson: { id: null, studentGroupId: dto.studentGroupId, subjectId: dto.subjectId }, candidate, exempt: dto.exempt }],
        { forWrite: true, ...(options?.proposal === true ? { proposal: true } : {}), ...(options?.capByCaller === true ? { capByCaller: true } : {}) },
      );
      if (!verdict!.ok) throw lessonRefusedConflict([{ verdict: verdict! }]);
      // Undantag med flit: the rules the request named that the time really breaks, saved on the lesson by name. The lesson is locked in the
      // same breath (an exemption rests on the lock), so a request that says the opposite is no request.
      const exempted = verdict!.exempted;
      if (exempted.length > 0 && dto.isLocked === false) throw new BadRequestException({ message: EXEMPTION_NEEDS_LOCK, code: EXEMPT_NEEDS_LOCK });

      const created = await tx.masterLesson.create({
        data: {
          schoolId: year.schoolId,
          academicYearId: dto.academicYearId,
          subjectId: dto.subjectId,
          studentGroupId: dto.studentGroupId,
          teacherId: dto.teacherId ?? null,
          coTeacherId: dto.coTeacherId ?? null,
          roomId: dto.roomId ?? null,
          dayOfWeek: dto.dayOfWeek,
          startTime: parseTimeString(dto.startTime),
          endTime: parseTimeString(dto.endTime),
          isLocked: exempted.length > 0 ? true : dto.isLocked ?? false,
          ...(exempted.length > 0 ? { exemptFrom: exempted } : {}),
          // Said out loud although the column already defaults to false. This
          // is the hand-placed lesson — the one regeneration must never take
          // for its own — and the claim reads here, where an admin's intent
          // enters the system, rather than in a schema default a later
          // migration is free to move. Not taken from the DTO on purpose
          // either: ownership follows from which code path ran, and no request
          // may declare itself the optimizer.
          isGenerated: false,
          recurrence: dto.recurrence ?? 'ALL_WEEKS',
          startDate: parseDateOrNull(dto.startDate),
          endDate: parseDateOrNull(dto.endDate),
          extraGroups: {
            create: candidate.extraGroupIds.map((studentGroupId) => ({
              studentGroupId,
            })),
          },
          participants: {
            create: [...new Set(candidate.studentIds)].map((studentId) => ({
              studentId,
            })),
          },
        },
        select: LESSON_SELECT,
      });

      const result = toResult(created);
      await this.writeChangeLog(tx, {
        schoolId: year.schoolId,
        academicYearId: dto.academicYearId,
        masterLessonId: created.id,
        actorId: user.userId ?? null,
        action: 'CREATE',
        before: null,
        after: result,
      });
      // The day the next lesson of the Ta in is judged against has this one on it (a parked lesson occupies nothing, and is on no day).
      if (batch) await batch.wrote(dto.academicYearId, { ...(await dayLessonOf(tx, batch, created)), isParked: created.isParked });

      // Read after the write, from the week as it now stands: the new lesson
      // is in it, and a breach it is no part of is not this edit's to report.
      const posts = created.isParked ? [] : await this.postsOf(tx, created);
      const warnings: LessonWarning[] = [...lunchWarningsOf([verdict!]), ...dayRuleWarningsOf([verdict!])];
      warnings.push(...(await this.distributionWarnings(tx, requireSchoolId(user), created, posts)));
      // The lesson a rast asks before it (board-rast-before.ts), of the week with this one in it; a proposal's write is asked of all its writes at once.
      if (!options?.proposal && !created.isParked) warnings.push(...(await rastBeforeWarnings(tx, user, dto.academicYearId, [result], new Map())));
      // Delade lektioner, from the same read: a lesson created by hand on a
      // shared post is somebody's, and may be one more than their share.
      warnings.push(...(await this.shareWarnings(tx, created, posts, null)));
      // A room the generator would not put the lesson in is told (E18c, g771): a hand may choose it, and is told that it did. A Ta in's rooms are none of a hand's: a brick's room is asked
      // `roomAllowed` and the school's LOCK rules by the lay, and a moved lesson's by the Ta in itself (BOARD_ROOM_NOT_ALLOWED), so it asks nothing here and pays no statement for it
      // (the budget spec and the adapter probe pin it).
      if (!batch) warnings.push(...(await this.roomWarnings(tx, user, created, { year, basis: rosters })));
      // Lärarens dag the same way, for the teachers the new lesson names. A
      // create reads no row the school's caps could be counted in — a year
      // has no relation to the work rules, and selecting its school would be
      // a statement of its own on every create — so a lesson created with a
      // teacher reads the teachers' caps (one statement), which is the gate
      // itself; the post's limits are counted in the year's read above. A lesson
      // created without a teacher asks nothing. That one statement is the
      // only thing a create pays in a school without a rule, and it is
      // pinned where the PATCH's statements are: the budget spec
      // (projected-rosters.budget.spec.ts) and the adapter probe's (z),
      // 'POST a lesson with a teacher'.
      warnings.push(
        ...(await this.teacherDayWarnings(
          tx,
          user,
          { caps: true, posts: (year._count?.teacherEmployments ?? 0) > 0 },
          created.academicYearId,
          [created],
          teachers,
        )),
      );
      // The walks between sites, only for a lesson in a room: one without a
      // room walks nowhere, and a create (which has no school statement to
      // count the figures in) asks nothing for it. With a room, one indexed
      // question at a school without a figure (readSiteMap).
      if (created.roomId !== null) {
        warnings.push(...(await this.travelWarnings(tx, rosters, batch ? await batch.once(`siteMap|${year.schoolId}`, () => readSiteMap(tx, year.schoolId)) : await readSiteMap(tx, year.schoolId), [created])));
      }

      this.logger.log(`Master lesson created manually [lesson=${created.id}]`);
      this.announce(tx, year.schoolId, mode, [created.id]);
      return { ...result, warnings };
    });
  }

  // ---------------------------------------------------------------------
  // The läsande frågan
  // ---------------------------------------------------------------------

  /**
   * Whether one or more tänkta drag would be let through, said the way the
   * write says no, and nothing written (E1). The moves are judged TOGETHER, as
   * one move: each lesson is held against the week with the others out of where
   * they stand and laid where they would go, as a block's card and a swap are
   * (`excludeIds`, and `alongside` read per candidate DAY, because a set that
   * moves lessons to several days has a mover on another day beside none of
   * them: swaps.service.ts clashesOf). Each answer is the verdict of the
   * PATCH that would follow, "låt stå" included, so a dialog that asks while
   * its fields are filled in is never stricter or milder than its save.
   */
  async judgeMoves(dto: JudgeLessonsDto, user: AuthenticatedUser): Promise<LessonJudgement> {
    return this.prisma.withRls(user, async (tx) => {
      const ids = dto.moves.map((move) => move.lessonId);
      if (new Set(ids).size !== ids.length) throw new BadRequestException({ message: 'moves: a lesson is named twice.', code: REQUEST_NOT_VALID, params: { reason: 'NAMED_TWICE' } });
      const lessons = await tx.masterLesson.findMany({
        where: { id: { in: ids } },
        select: {
          ...LESSON_SELECT,
          fromPlacement: true,
          isGenerated: true,
          subject: { select: { name: true } },
          school: {
            select: {
              id: true,
              _count: {
                select: { academicYears: { where: { AND: [SETTLED_CURRENT, { masterLessons: { some: { id: ids[0] } } }] } }, ...placementCounts(ids[0]!) },
              },
            },
          },
        },
      });
      if (lessons.length !== ids.length) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
      const leader = lessons[0]!;
      if (lessons.some((lesson) => lesson.academicYearId !== leader.academicYearId)) {
        throw new BadRequestException({ message: 'moves: the lessons are not of one läsår.', code: REQUEST_NOT_VALID, params: { reason: 'LESSONS_OF_TWO_YEARS' } });
      }
      const rosters = await rostersOfYear(tx, user, leader.academicYearId, {
        settledCurrent: leader.school._count.academicYears > 0,
      });

      const byId = new Map(lessons.map((lesson) => [lesson.id, lesson]));
      const planned = dto.moves.map((move) => {
        const lesson = byId.get(move.lessonId)!;
        const candidate = {
          dayOfWeek: move.dayOfWeek ?? lesson.dayOfWeek,
          startMinutes: move.startTime !== undefined ? toMinutes(parseTimeString(move.startTime)) : toMinutes(lesson.startTime),
          endMinutes: move.endTime !== undefined ? toMinutes(parseTimeString(move.endTime)) : toMinutes(lesson.endTime),
          teacherId: move.teacherId !== undefined ? move.teacherId : lesson.teacherId,
          coTeacherId: move.coTeacherId !== undefined ? move.coTeacherId : lesson.coTeacherId,
          roomId: move.roomId !== undefined ? move.roomId : lesson.roomId,
          extraGroupIds: [
            ...new Set(move.extraGroupIds !== undefined ? move.extraGroupIds : lesson.extraGroups.map((entry) => entry.studentGroupId)),
          ].filter((groupId) => groupId !== lesson.studentGroupId),
          studentIds: move.studentIds !== undefined ? move.studentIds : lesson.participants.map((entry) => entry.studentId),
          recurrence: move.recurrence ?? lesson.recurrence,
          startDate: move.startDate !== undefined ? parseDateOrNull(move.startDate) : lesson.startDate,
          endDate: move.endDate !== undefined ? parseDateOrNull(move.endDate) : lesson.endDate,
        };
        const was: JudgedCandidate = {
          dayOfWeek: lesson.dayOfWeek,
          startMinutes: toMinutes(lesson.startTime),
          endMinutes: toMinutes(lesson.endTime),
          teacherId: lesson.teacherId,
          coTeacherId: lesson.coTeacherId,
          roomId: lesson.roomId,
          extraGroupIds: lesson.extraGroups.map((entry) => entry.studentGroupId),
          recurrence: lesson.recurrence,
          startDate: lesson.startDate,
          endDate: lesson.endDate,
        };
        // A lesson set aside occupies nothing, and one edited on the tray asks nothing of where it was.
        const parking = move.isParked === true;
        // ... and neither does one that is on the tray and stays there: its remembered place is no place the others may not take.
        const occupies = !parking && !(lesson.isParked && move.isParked !== false);
        const stands = lesson.isParked ? (move.isParked === false ? null : candidate) : was;
        const landing: DayLesson = {
          id: lesson.id,
          teacherId: candidate.teacherId,
          coTeacherId: candidate.coTeacherId,
          roomId: candidate.roomId,
          studentGroupId: lesson.studentGroupId,
          subjectId: lesson.subjectId,
          startTime: new Date(Date.UTC(1970, 0, 1, 0, candidate.startMinutes)),
          endTime: new Date(Date.UTC(1970, 0, 1, 0, candidate.endMinutes)),
          recurrence: candidate.recurrence,
          startDate: candidate.startDate,
          endDate: candidate.endDate,
          subject: lesson.subject,
          extraGroups: candidate.extraGroupIds.map((studentGroupId) => ({ studentGroupId })),
          participants: candidate.studentIds.map((studentId) => ({ studentId })),
        };
        let placed = false;
        if (lesson.fromPlacement) {
          try {
            assertPlacedLessonStands(lesson, candidate);
          } catch {
            placed = true;
          }
        }
        if (candidate.startMinutes >= candidate.endMinutes) throw new BadRequestException({ message: 'startTime must be before endTime.', code: TIME_ORDER });
        // An exemption is asked of a lesson that is placed, not of one on the tray or going there (granskaren g467, L-3: the PATCH refuses it).
        const exempt = parking || (lesson.isParked && move.isParked !== false) ? undefined : move.exempt;
        return { lesson, candidate, stands, landing, parking, occupies, placed, exempt };
      });

      const judged = planned.flatMap((entry, index) => (entry.parking || entry.placed ? [] : [index]));
      const verdicts = await judgeLessons(
        tx,
        this,
        { academicYearId: leader.academicYearId, schoolId: leader.school.id, basis: rosters, ...placedOfYear(tx, placedCounted(leader.school._count), leader.academicYearId, leader.school.id) },
        judged.map((index) => {
          const { lesson, candidate, stands, exempt } = planned[index]!;
          return {
            lesson: { id: lesson.id, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId },
            candidate,
            stands,
            exempt,
            ...(onlyItsRowKeepsIt(lesson) ? { loose: true as const } : {}),
            excludeIds: ids,
            // The others as they would stand, and only the ones that land on this candidate's own day.
            alongside: planned
              .filter((other, otherIndex) => otherIndex !== index && other.occupies && other.candidate.dayOfWeek === candidate.dayOfWeek)
              .map((other) => other.landing),
          };
        }),
        { reads: new ConflictReads() },
      );
      const moves: MoveJudgement[] = planned.map((entry, index) => {
        const verdict = verdicts[judged.indexOf(index)];
        return {
          lessonId: entry.lesson.id,
          ok: !entry.placed && (verdict ? verdict.ok : true),
          ...(entry.placed ? { placed: true as const } : {}),
          refusals: (verdict?.refusals ?? []).map((refusal) => ({ ...refusal, text: lessonRefusalText(refusal) })),
          // What the answer yes to the move's `exempt` would save, and whether a refusal could be let through by one at all.
          exempted: verdict?.exempted ?? [],
          exemptable: verdict?.exemptable ?? false,
        };
      });
      return { ok: moves.every((move) => move.ok), moves };
    });
  }

  // ---------------------------------------------------------------------
  // Update
  // ---------------------------------------------------------------------

  async update(
    id: string,
    dto: UpdateMasterLessonDto,
    user: AuthenticatedUser,
    held?: PrismaClient,
    told?: ToldResult[],
    options?: LessonWriteOptions,
  ): Promise<UpdateMasterLessonResult> {
    // The hand edit's own request, not a write inside a transaction another caller holds (updateIn). Said here: `held` means something else further down.
    const ownRequest = held === undefined;
    return this.inTransaction(user, held, async (tx) => {
      // A Ta in's transaction keeps what no lesson it writes can change, and the year's lessons as it changes them (write-batch.ts); a hand edit has no batch and reads as it always did.
      const batch = batchOf(tx);
      const mode = batch ? await batch.once('mode', () => enterGrundschemaWrite(tx, requireSchoolId(user))) : await enterGrundschemaWrite(tx, requireSchoolId(user));
      // A function, because a request that says what the page saw reads the lesson again under its row lock when somebody wrote it meanwhile.
      const readLesson = () => tx.masterLesson.findUnique({
        where: { id },
        select: {
          ...LESSON_SELECT,
          // Förlagda poster: a lesson Generera wrote from a förläggning (below).
          fromPlacement: true,
          // Whether Generera laid it and nobody has taken it over: a lock on it makes it one of the engine's fixed lessons.
          isGenerated: true,
          // Säkerhetsnät: whether somebody wrote the lesson between this read and the row lock (stillAsSeen).
          updatedAt: true,
          school: {
            select: {
              id: true,
              timezone: true,
              // Whether the lesson's year is one R1 or R2 settles (the active
              // year, or one outside every chain), counted inside the
              // school's statement. A selected `academicYear` relation would
              // be a statement of its own; this way a lesson dragged in the
              // active year makes one statement fewer than when the refusal
              // scanned every läsår, and none more.
              _count: {
                select: {
                  academicYears: { where: { AND: [SETTLED_CURRENT, { masterLessons: { some: { id } } }] } },
                  // Lärarens dag's gate, in the same statement for the same
                  // reason (teacherDayCounts).
                  ...teacherDayCounts(id),
                  // Whether the lesson's year has a förläggning, for the clash rule (placementCounts).
                  ...placementCounts(id),
                  // Whether the school has a travel figure at all
                  // (Skolområden och restid): none, and the walks below ask
                  // nothing, in this statement and in no other.
                  siteTravelTimes: true,
                  // Whether it has split a timplanspost's lessons between
                  // teachers (delade lektioner), for the same reason.
                  teachingRequirementShares: true,
                  // Whether it has a rast that asks for a lesson before it
                  // (rastBeforeWarnings), for the same reason: a lift to the
                  // tray and a change of weeks or classes ask the judge nothing.
                  rasts: { where: { requiresLessonBefore: true } },
                  // Whether it has a lesson parked by hand, whose published rows a move in Direkt can land on (parkedRowsWarnings).
                  masterLessons: { where: { isParked: true } },
                },
              },
            },
          },
        },
      });
      let lesson = await readLesson();
      if (!lesson) {
        throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
      }
      // The year read without a lock, then the edit's share of the year's
      // regeneration lock before any row is locked (as on create).
      if (!batch?.exclusive) await lockYearForGrundschemaEdit(tx, lesson.academicYearId);
      // SÄKERHETSNÄT (E9): what the page saw, held to the lesson as it is under the row lock. Before anything is asked of the judge, because
      // a lesson that is not as the page saw it is not the lesson the page asked about, and its no or yes would be about another lesson.
      if (dto.expected) lesson = await this.stillAsSeen(tx, id, lesson, dto.expected, dto, readLesson);
      if (lesson.school._count.rasts > 0) noteSchoolAsksBefore(tx);
      // As on create. The same basis goes to the behörighet span below, so the
      // clash check and the warning read one set of pupils.
      const readRosters = () =>
        rostersOfYear(tx, user, lesson.academicYearId, {
          settledCurrent: lesson.school._count.academicYears > 0,
        });
      const rosters = batch ? await batch.once(`rosters|${lesson.academicYearId}`, readRosters) : await readRosters();

      // Merge the patch onto the current slot.
      const candidate = {
        dayOfWeek: dto.dayOfWeek ?? lesson.dayOfWeek,
        startMinutes:
          dto.startTime !== undefined
            ? toMinutes(parseTimeString(dto.startTime))
            : toMinutes(lesson.startTime),
        endMinutes:
          dto.endTime !== undefined
            ? toMinutes(parseTimeString(dto.endTime))
            : toMinutes(lesson.endTime),
        teacherId: dto.teacherId !== undefined ? dto.teacherId : lesson.teacherId,
        coTeacherId:
          dto.coTeacherId !== undefined ? dto.coTeacherId : lesson.coTeacherId,
        roomId: dto.roomId !== undefined ? dto.roomId : lesson.roomId,
        // Deduped for the same unique constraint as on create. Here the 409
        // came only after deleteMany had cleared the rows inside the same
        // transaction: rolled back, so nothing was lost, but the refusal
        // arrived after the work it refused had already begun.
        extraGroupIds: [
          ...new Set(
            dto.extraGroupIds !== undefined
              ? dto.extraGroupIds
              : lesson.extraGroups.map((entry) => entry.studentGroupId),
          ),
        ].filter((groupId) => groupId !== lesson.studentGroupId),
        studentIds:
          dto.studentIds !== undefined
            ? dto.studentIds
            : lesson.participants.map((entry) => entry.studentId),
        // A field the caller left out keeps the lesson's current value, so a
        // move never silently widens the weeks it occupies.
        recurrence: dto.recurrence ?? lesson.recurrence,
        startDate:
          dto.startDate !== undefined ? parseDateOrNull(dto.startDate) : lesson.startDate,
        endDate:
          dto.endDate !== undefined ? parseDateOrNull(dto.endDate) : lesson.endDate,
      };
      if (candidate.startMinutes >= candidate.endMinutes) {
        throw new BadRequestException({ message: 'startTime must be before endTime.', code: TIME_ORDER });
      }
      // Asked only when the request changes a date: a lesson stored with the pair the wrong way round, from before this was asked, can still be moved and be mended.
      if (candidate.startDate?.getTime() !== lesson.startDate?.getTime() || candidate.endDate?.getTime() !== lesson.endDate?.getTime()) {
        assertDatesInOrder(candidate.startDate, candidate.endDate);
      }
      if (lesson.fromPlacement && options?.judged !== true) assertPlacedLessonStands(lesson, candidate);
      // Undantag med flit: a lesson from a förläggning stands as the post says, and no exemption is given it here.
      if (lesson.fromPlacement && (dto.exempt?.length ?? 0) > 0) throw new BadRequestException({ message: EXEMPTION_NOT_FOR_PLACED, code: EXEMPT_NOT_FOR_PLACED });
      // Only for a lesson that stays on the tray. The request that parks a lesson may carry `exempt` (Gör om of a parking sends the snapshot of the
      // lesson as it stood, exemption and all): parking is not judged and ends the exemption, so nothing is saved and nothing is refused.
      if ((dto.exempt?.length ?? 0) > 0 && lesson.isParked && dto.isParked !== false) {
        throw new BadRequestException({ message: EXEMPTION_NOT_FOR_TRAY, code: EXEMPT_NOT_FOR_TRAY });
      }

      // Where the lesson stands now, as the judge reads it: for LÅT STÅ below, and for whether an exemption it carries is still for this time.
      const was: JudgedCandidate = {
        dayOfWeek: lesson.dayOfWeek,
        startMinutes: toMinutes(lesson.startTime),
        endMinutes: toMinutes(lesson.endTime),
        teacherId: lesson.teacherId,
        coTeacherId: lesson.coTeacherId,
        roomId: lesson.roomId,
        extraGroupIds: lesson.extraGroups.map((entry) => entry.studentGroupId),
        recurrence: lesson.recurrence,
        startDate: lesson.startDate,
        endDate: lesson.endDate,
      };
      // The rules the request answered yes to that the time really breaks (the judge's `exempted`): what is saved on the lesson.
      let granted: ExemptableRule[] = [];
      // What the judge lets through and says all the same: the lunch break taken, a rast, a day past the cap.
      let judgedWarnings: LessonWarning[] = [];

      // A lesson being set aside occupies nothing, so there is nothing for it
      // to clash with — the whole point of the tray is that A can leave slot X
      // while B is still there. Everything else, including putting a parked
      // lesson back, is a placement and is checked like one.
      const parking = dto.isParked === true;
      // A lock, an unlock or an empty save moves nothing and changes neither who nor what is in the way: the clash rule has nothing to be asked
      // that it did not find before the edit, and a lesson that is double-booked may be locked or unlocked all the same (granskaren g461, L-5:
      // "lås allt jag har ändrat" met a refusal for each such lesson). A move, a room, a teacher, classes or pupils, and an exemption named, are asked.
      const changesNothingJudged =
        !lesson.isParked &&
        dto.exempt === undefined &&
        candidate.dayOfWeek === was.dayOfWeek &&
        candidate.startMinutes === was.startMinutes &&
        candidate.endMinutes === was.endMinutes &&
        candidate.teacherId === was.teacherId &&
        (candidate.coTeacherId ?? null) === (was.coTeacherId ?? null) &&
        candidate.roomId === was.roomId &&
        candidate.recurrence === was.recurrence &&
        (candidate.startDate?.getTime() ?? null) === (was.startDate?.getTime() ?? null) &&
        (candidate.endDate?.getTime() ?? null) === (was.endDate?.getTime() ?? null) &&
        sameIds(candidate.extraGroupIds, was.extraGroupIds ?? []) &&
        sameIds(candidate.studentIds, lesson.participants.map((entry) => entry.studentId));
      // A lock on a lesson Generera laid (and nobody has taken over) is the edit that moves nothing and still changes what the engine reads: the lesson becomes a locked
      // lesson where it stands. The class's break is asked of it (judgeLessons, `locks`), and when the lock is all the edit is, nothing else is (`lockOnly`).
      const locksInPlace =
        dto.isLocked === true &&
        !lesson.isLocked &&
        !lesson.isParked &&
        lesson.isGenerated === true &&
        !lesson.fromPlacement &&
        lesson.extraGroups.length === 0 &&
        lesson.participants.length === 0 &&
        !placementChanged(candidate, was);
      // Pupils named on a lesson Generera laid and nobody has taken over leave a lesson the engine keeps (PRESERVED_FROM_REGENERATION: named pupils), a lock where it stands, as a lock does:
      // the class's break is asked of it too (g568). A second class is asked already, since it changes who the lesson is for (`placementChanged`); named pupils did not.
      const namesPupilsInPlace =
        !lesson.isLocked &&
        !lesson.isParked &&
        lesson.isGenerated === true &&
        !lesson.fromPlacement &&
        lesson.extraGroups.length === 0 &&
        lesson.participants.length === 0 &&
        candidate.studentIds.length > 0 &&
        !placementChanged(candidate, was);
      // A change of the weeks alone (odd, even, every week) moves nothing and still changes what the engine reads of the lesson: it is a lock, or the write hands it to the school (changesWindow
      // below), and in the periods that have a week of the other parity it is a lock or none. The class's break is asked of it as of a lock, where it stands (g568b L-7, E7a lunchdatum). A
      // change of its dates is a change of placement and is asked as a move.
      const changesWeeksInPlace = !lesson.isParked && candidate.recurrence !== was.recurrence && !placementChanged(candidate, was);
      // An unlock in the edit that moves the lesson leaves a lesson Generera lays again, not a lock (g557 L-4): the engine reads no lock of it, so the class's break is not asked of
      // where it lands. Only for a lesson that is Generera's own and stands alone (no other classes, no pupils named, no window of its own, no block): anything else stays a lock.
      const mayBeLoose =
        dto.isLocked === false &&
        lesson.isLocked &&
        lesson.isGenerated === true &&
        !lesson.isParked &&
        !lesson.fromPlacement &&
        lesson.extraGroups.length === 0 &&
        lesson.participants.length === 0 &&
        // ...and none after the edit: a PATCH that unlocks and gives the lesson a second class or names pupils leaves a lesson the engine keeps (extra class, named pupils), which is a lock (g568).
        candidate.extraGroupIds.length === 0 &&
        candidate.studentIds.length === 0 &&
        // No window of its own: a lesson whose weeks or dates are written becomes the school's (changesWindow below).
        candidate.recurrence === was.recurrence &&
        (candidate.startDate?.getTime() ?? null) === (was.startDate?.getTime() ?? null) &&
        (candidate.endDate?.getTime() ?? null) === (was.endDate?.getTime() ?? null);
      // A lesson of a block is moved by the block's rules and may become the school's (a split): it stays a lock here. The read is made only on this path, which is rare.
      const looseAfter = mayBeLoose && (!(await lessonMayHaveBlock(tx, lesson)) || (await readLessonBlock(tx, lesson)) === null);
      if (!parking && options?.judged !== true && (!changesNothingJudged || locksInPlace)) {
        // LÅT STÅ (lesson-judge.ts): the board's and the other schools' rules are asked of what the edit moves, so a
        // lesson that already stands against one of them may be given another room or lock. A lesson put back from
        // the tray stands nowhere, and is asked everything; one edited while it stays on the tray occupies nothing,
        // and its remembered place is asked nothing.
        const [verdict] = await judgeLessons(
          tx,
          this,
          { academicYearId: lesson.academicYearId, schoolId: lesson.school.id, basis: rosters, ...placedOfYear(tx, placedCounted(lesson.school._count), lesson.academicYearId, lesson.school.id) },
          [
            {
              lesson: {
                id: lesson.id,
                studentGroupId: lesson.studentGroupId,
                // No PATCH moves a lesson to another subject, so the stored one is
                // the one whose requirement carries the buffer.
                subjectId: lesson.subjectId,
              },
              candidate,
              stands: lesson.isParked ? (dto.isParked === false ? null : candidate) : was,
              exempt: dto.exempt,
              ...(locksInPlace || namesPupilsInPlace || changesWeeksInPlace ? { locks: true } : {}),
              ...(locksInPlace && changesNothingJudged ? { lockOnly: true } : {}),
              ...(looseAfter || onlyItsRowKeepsIt(lesson) ? { loose: true } : {}),
            },
          ],
          { forWrite: true, ...(options?.proposal === true ? { proposal: true } : {}), ...(options?.capByCaller === true ? { capByCaller: true } : {}) },
        );
        // The exception filter forwards `message` as the problem detail, and a code with flat params beside it.
        if (!verdict!.ok) throw lessonRefusedConflict([{ verdict: verdict! }]);
        granted = verdict!.exempted;
        judgedWarnings = [...lunchWarningsOf([verdict!]), ...dayRuleWarningsOf([verdict!])];
      }
      if (granted.length > 0 && dto.isLocked === false) throw new BadRequestException({ message: EXEMPTION_NEEDS_LOCK, code: EXEMPT_NEEDS_LOCK });
      /*
       * UNDANTAG MED FLIT, for the time it was given for. An exemption the lesson carries ends with an edit that is not asked yes again:
       * it moved (another day, clock, weeks or classes: a placement the judge asked everything of, and which holds), its lock is taken
       * off, or it goes to the tray. A request that names `exempt` says what the lesson is exempt from NOW, whatever it was before: the
       * rules it named that the time breaks, and `[]` takes it back. The trigger MasterLessons_exemption_ends ends it for any writer that
       * leaves it standing across such an edit; this is the same rule said by the writer that knows.
       */
      const stored = exemptionsOf(lesson.exemptFrom);
      const placedAgain = lesson.isParked ? dto.isParked === false : placementChanged(candidate, was);
      const endsExemption =
        stored.length > 0 && dto.exempt === undefined && (placedAgain || dto.isLocked === false || dto.isParked === true);
      if (granted.length > 0) await keepExemptions(tx);

      /*
       * Behörighet for whoever this PATCH puts on the lesson — the timplan's
       * question, asked of the lesson's own attendance (its classes and named
       * pupils) over the läsår. Only behörighet: the load report is computed
       * from the timplan, not from lessons, so a lesson has no load to be over.
       * Asked of a teacher the PATCH names anew; keeping the one it had is not
       * an assignment. REFUSE is a 409 here, before anything is written.
       */
      const assignees: { userId: string; role: StaffingRole }[] = [];
      if (options?.judged !== true && dto.teacherId && dto.teacherId !== lesson.teacherId) {
        assignees.push({ userId: dto.teacherId, role: 'TEACHER' });
      }
      if (options?.judged !== true && dto.coTeacherId && dto.coTeacherId !== lesson.coTeacherId) {
        assignees.push({ userId: dto.coTeacherId, role: 'CO_TEACHER' });
      }
      const warnings: LessonWarning[] =
        assignees.length > 0
          ? settleFindings(
              await lessonQualificationFindings(tx, {
                schoolId: lesson.school.id,
                academicYearId: lesson.academicYearId,
                subjectId: lesson.subjectId,
                groupIds: [lesson.studentGroupId, ...candidate.extraGroupIds],
                studentIds: candidate.studentIds,
                assignees,
                rosters,
              }),
            )
          : [];
      warnings.push(...judgedWarnings);

      /*
       * A PARALLEL BLOCK'S LESSON MOVED BY HAND (block-lessons.ts, blockMoveOf).
       * Out of its card — other members of its block stood beside it — it
       * splits the block: the lesson is the school's from now on, so the next
       * generation refuses the block as partly locked instead of undoing the
       * move unasked, and the save says so. From no card onto a slot where
       * members stand, it joins their card and takes the card's owner, and its
       * lock unless this PATCH changes the lesson's — an undo of a split, or
       * "flytta tillbaka med blocket", puts the block back as the generation
       * will place it. A move from no card to no card is any move.
       *
       * A lesson put back from Parkering is judged from the slot it remembers:
       * set aside from its card and placed somewhere else, it has left the card
       * as surely as a drag would have taken it.
       *
       * Asked of a move that leaves the lesson placed — another slot or other
       * weeks, or put back from the tray: one statement. A lesson set aside,
       * edited while it stays on the tray, or saved with the weeks it already
       * has (the lesson dialog's every save, an undo's every restore),
       * occupies nothing new and is no move of a block's.
       */
      const placedAfter = dto.isParked === false || (!lesson.isParked && dto.isParked !== true);
      const landing: BlockSlot = {
        dayOfWeek: candidate.dayOfWeek,
        startTime: clockOf(candidate.startMinutes),
        endTime: clockOf(candidate.endMinutes),
        recurrence: candidate.recurrence,
        startDate: toDateStringOrNull(candidate.startDate),
        endDate: toDateStringOrNull(candidate.endDate),
      };
      const origin: BlockSlot = {
        dayOfWeek: lesson.dayOfWeek,
        startTime: toHHMM(lesson.startTime),
        endTime: toHHMM(lesson.endTime),
        recurrence: lesson.recurrence,
        startDate: toDateStringOrNull(lesson.startDate),
        endDate: toDateStringOrNull(lesson.endDate),
      };
      const movesTheLesson = placedAfter && (lesson.isParked || !sameSlot(landing, origin));
      // A window is written when it differs from the lesson's own, and not when
      // it is only sent: the lesson dialog sends the weeks as they stood on every
      // save and an undo on every restore, and a save that changes a room is no
      // change of them. Counted as written it would hand a lesson Generera made
      // to the school at the first Spara, under a sentence that said the engine
      // still owned it (granskaren g509, M-3), and leave a block's lesson
      // refused with its whole block as partly locked.
      const changesWindow =
        landing.recurrence !== origin.recurrence ||
        landing.startDate !== origin.startDate ||
        landing.endDate !== origin.endDate;
      const block = movesTheLesson && (await lessonMayHaveBlock(tx, lesson)) ? await readLessonBlock(tx, lesson) : null;
      const inBlock = block !== null && block.siblings.length > 0;
      const blockMove =
        inBlock && movesTheLesson ? blockMoveOf(block, origin, landing) : null;
      // A lesson lifted off the tray by a request that restates its lock as unlocked is the snapshot of the lesson as it stood (the page's Ångra of a parking
      // writes the whole snapshot, lock and all): it is where it was and no move by hand, so it is not locked and nothing is said (g554). A put back that
      // says nothing of the lock (Sätt tillbaka, a drag from the tray) is a move as before.
      const restoresTheTray = lesson.isParked && dto.isParked === false && dto.isLocked === false;
      // The undo of a move says the lock the lesson had before it (isLocked: false) and expects the lock the move gave it (expected.isLocked: true). When a colleague has taken that lock off since,
      // the lesson stands unlocked and the undo, which is let through because it asks for what already stands, must not lock it again as a move by hand would: the lesson had no lock before the
      // move and has none now (g564). A save from the dialog restates isLocked: false of a lesson it saw unlocked, and expects nothing of the lock, so it is a move by hand as before.
      const takesOffTheLockItSaw = dto.isLocked === false && dto.expected?.isLocked === true;
      const locksByMove = movesTheLesson && !inBlock && !lesson.isLocked && !lesson.fromPlacement && dto.isLocked !== true && !restoresTheTray && !takesOffTheLockItSaw;
      if (block && blockMove?.kind === 'split') {
        warnings.push({ code: BLOCK_SPLIT, params: { block: block.name } });
      }

      // WHO ELSE ATTENDS (E9, beslutet ~16:45 och ~17:40): only a list the edit CHANGES is written, judged against the lesson as the page read it. A dialog saves both
      // lists every time, and an unchanged one costs nothing and clobbers nothing: a colleague who changed it meanwhile keeps their change. A list that does change
      // is read again under the lesson's own row lock before it is compared and written (FOR NO KEY UPDATE, as stillAsSeen holds the row): two edits of the lists at once
      // otherwise each judged against the list as it was before the other, and left the rows with the first one's copy and the lesson with the second one's (five of
      // five tries, g549). The year's edit lock is held already, so the order is the one every writer keeps: the year, the lesson, its rows.
      const wantsGroups =
        dto.extraGroupIds !== undefined &&
        !sameSetOf(candidate.extraGroupIds, lesson.extraGroups.map((entry) => entry.studentGroupId));
      const wantsStudents =
        dto.studentIds !== undefined && !sameSetOf(candidate.studentIds, lesson.participants.map((entry) => entry.studentId));
      const held = wantsGroups || wantsStudents ? await audienceUnderLock(tx, id) : null;
      // THE TRAY (S2b, tray-rows.ts). A lift from the tray is answered with the weeks the lesson had rows in, read before the write ends a note; a parking that says
      // which weeks (the board's Ångra of the lift) keeps those rows and no others: taken now in Direkt, before the rows are moved, and by the next publication in Utkast.
      // Read only for the hand edit's own request: a caller that writes inside its own transaction (Flera på en gång, Ta in, the split) has no Ångra to send them back,
      // and a read for each of its lessons is a statement of the mass edit's budget.
      const liftedWeeks = ownRequest && lesson.isParked && dto.isParked === false ? ((await trayWeeksOf(tx, [id])).get(id) ?? []) : undefined;
      const backToTray = !batch && dto.isParked === true && !lesson.isParked && dto.trayWeeks !== undefined && dto.propagate !== false;
      let trayTaken = { removed: 0, handChanged: 0 };
      if (backToTray && mode === 'DIRECT') {
        // As a restore: a publication of the year side by side with this could lay the rows again that are taken (restoreInTransaction).
        await claimYearPublication(tx, lesson.school.id, lesson.academicYearId);
        trayTaken = await takeTrayRowsOfUndo(tx, { id, keeps: { weeks: dto.trayWeeks! } }, dto.confirmHandChanged, new Date());
      }
      const updated = await tx.masterLesson.update({
        where: { id },
        data: {
          dayOfWeek: candidate.dayOfWeek,
          ...(dto.isParked !== undefined ? { isParked: dto.isParked } : {}),
          ...(dto.startTime !== undefined
            ? { startTime: parseTimeString(dto.startTime) }
            : {}),
          ...(dto.endTime !== undefined
            ? { endTime: parseTimeString(dto.endTime) }
            : {}),
          ...(dto.roomId !== undefined ? { roomId: dto.roomId } : {}),
          ...(dto.teacherId !== undefined ? { teacherId: dto.teacherId } : {}),
          ...(dto.coTeacherId !== undefined ? { coTeacherId: dto.coTeacherId } : {}),
          ...(dto.isLocked !== undefined ? { isLocked: dto.isLocked } : {}),
          // Låset vid en flytt (E4, beslut 2): a lesson moved by hand is the school's and is locked, in sight (`lockedByMove`), or the next Generera
          // lays it where it was. Not for a lock the request set or took off itself, and not for a lesson of a parallel block, whose lock is the block's.
          ...(locksByMove ? { isLocked: true } : {}),
          ...(dto.exempt !== undefined || endsExemption ? { exemptFrom: dto.exempt !== undefined ? granted : [] } : {}),
          ...(dto.recurrence !== undefined ? { recurrence: dto.recurrence } : {}),
          ...(dto.startDate !== undefined
            ? { startDate: parseDateOrNull(dto.startDate) }
            : {}),
          ...(dto.endDate !== undefined
            ? { endDate: parseDateOrNull(dto.endDate) }
            : {}),
          /*
           * Writing a window hands the lesson to whoever wrote it.
           *
           * Regeneration replaces what the optimizer made and nobody has since
           * touched. A generated lesson now arrives carrying its requirement's
           * window, so the window by itself no longer says who put it there.
           * Without this line an administrator who narrows a generated lesson
           * to odd weeks, or to one term, leaves `isGenerated` true — and the
           * next regeneration deletes the very intent they just expressed,
           * without saying so.
           *
           * Only a window that CHANGES flips ownership, not every edit and not
           * a window only sent along (changesWindow), and the difference
           * is what the engine can express. It plans no dates, and odd or
           * even weeks only as the requirement's own (A/B-veckor), so a window
           * written on the lesson is unreproducible and preserving it is the
           * only way not to lose it. A moved time it can express perfectly well and simply
           * decided otherwise about — pinning that is what the lock is for, and
           * the lock is visible on the lesson. Flipping here on every edit would
           * make each nudge a second, invisible lock and leave the padlock
           * meaning nothing.
           */
          // Never on a lesson Generera wrote from a förläggning, and none of
          // them gets here: its window is the post's and a different one is
          // refused above (assertPlacedLessonStands), one restated is no change,
          // and handed over it would be kept beside its förläggning as a
          // second copy of the same lesson (review of #293, MEDEL-2).
          ...(changesWindow ? { isGenerated: false } : {}),
          // The block's say comes last: joining a card makes the lesson the
          // card's, whatever the window above said (the window is the card's
          // own, or the slot would not be the card's), and a split is the
          // school's.
          ...(blockMove?.kind === 'join'
            ? {
                isGenerated: blockMove.isGenerated,
                ...((dto.isLocked === undefined || dto.isLocked === lesson.isLocked) &&
                blockMove.isLocked !== null
                  ? { isLocked: blockMove.isLocked }
                  : {}),
              }
            : blockMove?.kind === 'split'
              ? { isGenerated: false }
              : {}),
          // An exemption rests on the lock: granted, the lesson is locked whatever the block's card said of it.
          ...(granted.length > 0 ? { isLocked: true } : {}),
          ...(wantsGroups
            ? {
                extraGroups: {
                  deleteMany: {},
                  create: candidate.extraGroupIds.map((studentGroupId) => ({
                    studentGroupId,
                  })),
                },
              }
            : {}),
          ...(wantsStudents
            ? {
                participants: {
                  deleteMany: {},
                  create: [...new Set(candidate.studentIds)].map((studentId) => ({
                    studentId,
                  })),
                },
              }
            : {}),
        },
        select: LESSON_SELECT,
      });
      // Written after the lesson's own write, which ends an earlier note (the database's trigger).
      if (backToTray && mode === 'DRAFT') await noteTrayRows(tx, lesson.academicYearId, [{ id, keeps: { weeks: dto.trayWeeks! } }]);
      // The lesson as the Ta in has made it: the year's lessons that are read afterwards have it there (or not at all, when it is parked and occupies nothing).
      // A lesson a förläggning wrote cannot be moved (assertPlacedLessonStands), so what the read said of it still holds: laid back from the tray it stands for its row again.
      if (batch) await batch.wrote(updated.academicYearId, { ...(await dayLessonOf(tx, batch, { ...updated, fromPlacement: lesson.fromPlacement, isGenerated: lesson.isGenerated })), isParked: updated.isParked });
      // What the edit ended, said from the row as it is now (the trigger's say included), unless the request itself took it back.
      const lostRules = dto.exempt === undefined ? stored.filter((rule) => !exemptionsOf(updated.exemptFrom).includes(rule)) : [];
      if (lostRules.length > 0) warnings.push({ code: EXEMPTION_ENDED, params: { rules: lostRules.join(',') } });
      // A room of another kind than the subject demands is told (E18c), when the edit is what gave the lesson the room.
      if (!batch && updated.roomId !== null && updated.roomId !== lesson.roomId) {
        const year = { id: lesson.academicYearId, schoolId: lesson.school.id, gradeNumbering: await gradeNumberingOf(tx, lesson.academicYearId) };
        warnings.push(...(await this.roomWarnings(tx, user, updated, { year, basis: rosters })));
      }

      // In DRAFT the edit is a draft: the calendar keeps what was published
      // until a publish carries the change over (src/publication).
      //
      // A SLOT that changed (the day, the clock, the room, the teacher, the weeks) carries every upcoming row, as it always has. An edit that moved nothing (a lock,
      // a note, a change of who attends) must not: propagateTemplateChange in that mode writes the lesson's room and clock on EVERY upcoming row and counts every one
      // as moved, so such an edit reset a room somebody had changed for a day, asked the school the question of Direkt and told the class that its schedule had
      // changed (g549, mätt). It still LOOKS at the rows, though (`onlyDrift`): an earlier edit with `propagate: false`, or a lesson that was parked while its rows
      // stood, can have left rows that no longer agree with the lesson, and every edit used to heal them. Now only the rows whose clock is not the lesson's, and the
      // ones that no longer stand on the lesson's weeks, are written or taken, and only they are counted, so that the school is asked and the class told exactly
      // when a row changed. A room somebody gave a row for a day is not drift and is left (g549, beslutet ~17:40 punkt 4).
      const slotMoved =
        updated.dayOfWeek !== lesson.dayOfWeek ||
        toMinutes(updated.startTime) !== toMinutes(lesson.startTime) ||
        toMinutes(updated.endTime) !== toMinutes(lesson.endTime) ||
        updated.roomId !== lesson.roomId ||
        updated.teacherId !== lesson.teacherId ||
        updated.recurrence !== lesson.recurrence ||
        (updated.startDate?.getTime() ?? null) !== (lesson.startDate?.getTime() ?? null) ||
        (updated.endDate?.getTime() ?? null) !== (lesson.endDate?.getTime() ?? null);
      const { moved: propagatedLessons, removed: removedByMove, lostDayOperations, leftOpen } =
        dto.propagate === false || mode === 'DRAFT'
          ? { moved: 0, removed: 0, lostDayOperations: [] as LostDayOperation[], leftOpen: 0 }
          : await propagateTemplateChange(tx, lesson, updated, {
              timezone: lesson.school.timezone,
              schoolId: lesson.school.id,
              academicYearId: lesson.academicYearId,
              ...(slotMoved ? {} : { onlyDrift: true }),
            });
      if (leftOpen > 0) warnings.push({ code: 'TEACHER_AWAY_PASSES_OPEN', params: { count: leftOpen } });
      const removedCalendarLessons = removedByMove + trayTaken.removed;
      // WHO ELSE ATTENDS (E9, beslutet ~16:45): a published row carries its own copy of the extra classes and the named pupils (lesson-audience.ts), which
      // nothing rewrote: a class the edit gave the lesson never saw it, and a class it took off still did. The copy is carried to the rows that still bear the old
      // one, in this transaction, after the rows have moved. Only when the edit names the lists and they differ, so that every other edit sends what it sent
      // (the statement counts of the adapter probe's (z) are held to that). In DRAFT the publication does it (carryDraft); `propagate: false` is the caller's word
      // that the calendar is not to be touched, and it is not.
      const audienceBefore: Audience = held ?? {
        groupIds: lesson.extraGroups.map((entry) => entry.studentGroupId),
        studentIds: lesson.participants.map((entry) => entry.studentId),
      };
      const audienceAfter: Audience = {
        groupIds: updated.extraGroups.map((entry) => entry.studentGroupId),
        studentIds: updated.participants.map((entry) => entry.studentId),
      };
      const audienceRows =
        held !== null && dto.propagate !== false && mode !== 'DRAFT' && audienceChanged(audienceBefore, audienceAfter)
          ? (
              await rewriteAudience(tx, {
                schoolId: lesson.school.id,
                masterLessonId: id,
                before: audienceBefore,
                after: audienceAfter,
                now: new Date(),
              })
            ).rows
          : 0;
      // A lesson parked by hand keeps its published rows and the board shows their time as free: rows this edit has just moved onto one, or given a class or a pupil who has the parked one, are
      // said (Utkast's publication asks its own). Asked after the rows' classes and pupils have followed the lesson (rewriteAudience).
      const parkedBesides = lesson.school._count.masterLessons - (lesson.isParked ? 1 : 0);
      if (!batch && !options?.proposal && !options?.parkedByCaller && (propagatedLessons > 0 || audienceRows > 0) && !updated.isParked && parkedBesides > 0) {
        warnings.push(...(await parkedRowsWarnings(tx, user, { academicYearId: lesson.academicYearId, movedLessonIds: [id] })));
      }
      // Direkt: the edit reached published lessons. The first one in a published period is asked of the school before it goes (P5,
      // beslut 8); the throw rolls the whole edit back, so nothing has moved and no notice has gone.
      await requireDirectReachAnswered(tx, {
        academicYearId: lesson.academicYearId,
        mode,
        reached: propagatedLessons + removedCalendarLessons + audienceRows,
      });

      // The ämnesfördelning, asked of the week as the PATCH leaves it. A
      // warning and never a 409: a school that puts two idrott lessons on one
      // Monday by hand has decided to, and the generator still keeps the rule
      // for every lesson it places (see common/subject-distribution.ts).
      // Asked only of an edit that can change which days the post's lessons
      // run on — another weekday, other weeks, back from the tray — so a
      // lesson nudged within its own day costs no statement for it.
      // The weeks count when they CHANGE (changesWindow), not when they are only sent: the dialog sends them as they stood on every save, and a save that changes a room is no change of the week (g511 L-7).
      const movesTheWeek = candidate.dayOfWeek !== lesson.dayOfWeek || changesWindow || (lesson.isParked && dto.isParked === false);
      // Delade lektioner: a lesson given another teacher, or moved to other
      // weeks or back from the tray, changes whose lessons the weeks hold —
      // asked only at a school with a share at all, counted inside the
      // school's statement (siteTravelTimes' way), so every other school
      // sends what it sent.
      // Samläsning: a class the edit gives the lesson has it in its post from now, so its ämnesfördelning and shares are asked, the others' only when the week moves.
      const joined = audienceAfter.groupIds.filter((groupId) => groupId !== updated.studentGroupId && !audienceBefore.groupIds.includes(groupId));
      const movesTheShares =
        lesson.school._count.teachingRequirementShares > 0 &&
        (movesTheWeek || updated.teacherId !== lesson.teacherId || joined.length > 0);
      const spreadOf = movesTheWeek ? classesAnswered(updated) : joined;
      const sharesOf = !movesTheShares ? [] : movesTheWeek || updated.teacherId !== lesson.teacherId ? classesAnswered(updated) : joined;
      if (spreadOf.length > 0 || sharesOf.length > 0) {
        const posts = updated.isParked ? [] : await this.postsOf(tx, updated, [...new Set([...spreadOf, ...sharesOf])]);
        if (spreadOf.length > 0) warnings.push(...(await this.distributionWarnings(tx, requireSchoolId(user), updated, posts.filter((entry) => spreadOf.includes(entry.studentGroupId)))));
        if (sharesOf.length > 0) warnings.push(...(await this.shareWarnings(tx, updated, posts.filter((entry) => sharesOf.includes(entry.studentGroupId)), lesson.teacherId)));
      }
      // The walks between sites, asked of an edit that can change who walks
      // where and when: the day, the times, the weeks, the room, the
      // teachers, the classes or pupils on it, or a lesson back from the
      // tray. A lock or a note asks nothing.
      const movesTheWalks =
        movesTheWeek ||
        candidate.startMinutes !== toMinutes(lesson.startTime) ||
        candidate.endMinutes !== toMinutes(lesson.endTime) ||
        updated.roomId !== lesson.roomId ||
        updated.teacherId !== lesson.teacherId ||
        updated.coTeacherId !== lesson.coTeacherId ||
        dto.extraGroupIds !== undefined ||
        dto.studentIds !== undefined;
      if (movesTheWalks && lesson.school._count.siteTravelTimes > 0) {
        warnings.push(...(await this.travelWarnings(tx, rosters, await readSiteMap(tx, lesson.school.id), [updated])));
      }

      // Lärarens dag, asked of the week as the PATCH leaves it, beside the
      // ämnesfördelning and a warning for the same reason. Asked about every
      // teacher of a lesson that moved — another slot, other weeks, back from
      // the tray — and about a teacher this PATCH put on a lesson that stays,
      // whose week has gained it. A teacher who keeps a lesson that keeps its
      // slot has the week they had, so a room, a lock, or the dialog's save
      // that restates what it shows asks nothing; nor does a lesson on the
      // tray, which occupies nothing.
      const teachersBefore = new Set([lesson.teacherId, lesson.coTeacherId]);
      const teachersAfter = [updated.teacherId, updated.coTeacherId];
      warnings.push(
        ...(await this.teacherDayWarnings(
          tx,
          user,
          teacherDayGateOf(lesson.school._count),
          lesson.academicYearId,
          [updated],
          !placedAfter
            ? []
            : movesTheLesson
              ? teachersAfter
              : teachersAfter.filter((teacherId) => !teachersBefore.has(teacherId)),
        )),
      );

      const before = toResult(lesson);
      const after = toResult(updated);
      // The lesson a rast asks before it (board-rast-before.ts), of the week as the PATCH leaves it against the week as it stood; a school with no such rast notes none and asks nothing.
      // A lift to the tray is asked too; an edit of a lesson that stays there changes no day.
      if (!options?.proposal && !options?.rastByCaller && !(lesson.isParked && updated.isParked)) {
        const slot = { dayOfWeek: lesson.dayOfWeek, startMinutes: toMinutes(lesson.startTime), endMinutes: toMinutes(lesson.endTime) };
        const { recurrence, startDate, endDate, extraGroupIds } = before;
        const stood = lesson.isParked ? [] : [[lesson.id, { ...slot, recurrence, startDate, endDate, extraGroupIds }] as const];
        warnings.push(...(await rastBeforeWarnings(tx, user, lesson.academicYearId, [after], new Map(stood))));
      }
      await this.writeChangeLog(tx, {
        schoolId: lesson.school.id,
        academicYearId: lesson.academicYearId,
        masterLessonId: lesson.id,
        actorId: user.userId ?? null,
        action: 'UPDATE',
        before,
        after,
      });

      this.logger.log(
        `Master lesson adjusted [lesson=${id}, propagated=${propagatedLessons}, removed=${removedCalendarLessons}]`,
      );
      this.announce(tx, lesson.school.id, mode, [id]);

      // In-app schedule-change notice to affected classes once published
      // lessons actually moved — or disappeared, which the class needs to
      // hear about just as much.
      // Told together by the mass edit (told) only for a change that moved or took rows. A change of who attends is told here, to those who had the lesson and those who have it.
      if (told && audienceRows === 0 && (propagatedLessons > 0 || removedCalendarLessons > 0)) {
        told.push({ ...after, taughtBefore: [before.teacherId, before.coTeacherId] });
      } else if (propagatedLessons > 0 || removedCalendarLessons > 0 || audienceRows > 0) {
        // The notice describes the lesson as it is after this update, so it
        // goes to the roster attending it after this update. Read off the
        // stored row, a class the same patch attached never heard about the
        // lessons it now has, and a class it detached was told about a slot
        // that is no longer theirs. The roster is the one reader's
        // (lesson-roster.ts): the classes, their teaching groups and the
        // pupils named on the lesson, as they are now.
        //
        // A change of who attends tells everybody the lesson had and everybody it has, once each (the sum of the roster before and the roster after, from the
        // participants as they were under the lesson's lock): the class that was taken off must hear that the lesson is gone from its week.
        const recipients =
          audienceRows > 0
            ? await (async () => {
                const [was, now] = await this.notifications.recipientsPerLesson(tx, [
                  { subjectId: after.subjectId, groupIds: [lesson.studentGroupId, ...audienceBefore.groupIds], participantIds: audienceBefore.studentIds },
                  { subjectId: after.subjectId, groupIds: [lesson.studentGroupId, ...audienceAfter.groupIds], participantIds: audienceAfter.studentIds },
                ]);
                return audienceRecipients(was ?? [], now ?? []);
              })()
            : await this.notifications.recipientsForLessons(tx, [
                {
                  subjectId: after.subjectId,
                  groupIds: [lesson.studentGroupId, ...after.extraGroupIds],
                  participantIds: after.studentIds,
                },
              ]);
        const subject = await tx.subject.findUnique({
          where: { id: lesson.subjectId },
          select: { name: true },
        });
        // A lesson that goes back to the tray and only loses rows (S2b) is told by the place it had, as a restore tells a lesson that went: the tray's time is
        // one it was never at in those weeks.
        const place = backToTray && trayTaken.removed > 0 && propagatedLessons === 0 ? before : after;
        await this.notifications.notifyUsers(tx, {
          schoolId: lesson.school.id,
          userIds: recipients,
          type: 'SCHEDULE_CHANGED',
          children: await this.notifications.childrenToName(tx, recipients),
          meta: {
            subjectName: subject?.name ?? '',
            dayOfWeek: place.dayOfWeek,
            startTime: place.startTime,
            endTime: place.endTime,
          },
        });
        const taught = taughtChange(after.id, { ...after, ...place, teacherId: after.teacherId, coTeacherId: after.coTeacherId, subjectId: after.subjectId }, [before.teacherId, before.coTeacherId]);
        if (options?.taughtByCaller) options.taughtByCaller.push(taught);
        else await tellTeachers(tx, this.notifications, { schoolId: lesson.school.id, actorId: user.userId, changes: [taught] });
      }

      return {
        ...after,
        propagatedLessons,
        removedCalendarLessons,
        removedWithDayWork: lostDayOperations.length + trayTaken.handChanged,
        audienceLessons: audienceRows,
        warnings,
        ...(locksByMove ? { lockedByMove: true as const } : {}),
        ...(liftedWeeks !== undefined ? { trayWeeks: liftedWeeks } : {}),
      };
    });
  }

  // ---------------------------------------------------------------------
  // Block i schemat: a parallel block's card, moved and locked as one
  // ---------------------------------------------------------------------

  /**
   * The lesson as the page saw it, or a 409. The row is held to COMMIT first (NO KEY UPDATE, as a block card's rows are: calendar lessons
   * reference them, and FOR UPDATE would wait out every writer of one), so that what is compared is what is written over, and a request
   * that was beside another one that wrote the lesson meets that write and not the state before it. The lesson read before the lock is read
   * again only when somebody wrote it meanwhile: a request that sends no `expected` pays nothing, and one that does pays one statement.
   *
   * "Wrote it" is a different `updatedAt`, and the three foreign keys that the database itself sets to null when the room or a teacher it names is deleted (ON
   * DELETE SET NULL writes no `updatedAt`): the lock statement returns them too, at no cost, and a lesson whose room or teacher went in that gap is read again
   * (g515 L-1). What a delete takes out of the lesson's lists (its extra classes, its named pupils: a cascade) is not seen by the lock statement and still is
   * not. Nothing is written over by that: a request that writes the list with the member that went is refused by the key (P2003, a 400, nothing written), and one that
   * does not write the list goes through on the list as the delete left it (probe-sakerhetsnat.ts, sn-j; docs/schedule-editing.md).
   */
  private async stillAsSeen<T extends LessonAsStored & { updatedAt: Date }>(
    tx: PrismaClient,
    id: string,
    read: T,
    expected: ExpectedLessonDto,
    writes: ExpectedLessonDto,
    readAgain: () => Promise<T | null>,
  ): Promise<T> {
    const [held] = await tx.$queryRaw<Array<{ updatedAt: Date; roomId: string | null; teacherId: string | null; coTeacherId: string | null }>>`
      SELECT "updatedAt", "roomId", "teacherId", "coTeacherId" FROM "MasterLessons" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`;
    if (!held) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
    const unwritten =
      held.updatedAt.getTime() === read.updatedAt.getTime() &&
      held.roomId === read.roomId &&
      held.teacherId === read.teacherId &&
      held.coTeacherId === read.coTeacherId;
    const now = unwritten ? read : await readAgain();
    if (!now) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
    const changed = changedSince(now, expected, writes);
    if (changed.length > 0) throw lessonChanged(changed);
    return now;
  }

  /**
   * Moves a block card — the lessons of a parallel block's members that stand
   * in one slot — to another slot, as ONE move.
   *
   * THE LESSONS MUST BE THE WHOLE CARD. One läsår and one block (by each
   * lesson's post, the key block-lessons.ts reads it by), one lesson per
   * member — else a 400 NOT_A_BLOCK_CARD — and every lesson of the block in
   * that slot, all placed, read under a row lock: else a 409
   * BLOCK_CARD_STALE, because a page that no longer shows what it was asked
   * about would move lessons it did not see, or leave one behind and split
   * the block unasked.
   *
   * JUDGED AS ONE MOVE by the PATCH's own clash check (findConflicts): each
   * member against the rest of the new day with the card's lessons left out
   * of where they stood, and against the members after it at the new slot, so
   * a clash among them is named once. Any clash refuses the whole card with
   * the PATCH's 409, each sentence after the member it is about.
   *
   * THE OWNER STAYS: the engine places a block's lessons together, so a card
   * it placed is still its own after a move it could have made, and the next
   * generation places the block again (block-lessons.ts). Only day and clock
   * are written to the members; weeks, rooms and teachers are each member's
   * own. A lesson of the block the card lands beside joins it and takes its
   * owner.
   *
   * A CARD MOVED BY HAND LOCKS ITS BLOCK (E4, beslut 2): the school moved it,
   * so the next generation must not lay it again where it stood. The lock is
   * the block's, lockBlock's own write (every placed lesson of every member,
   * and of a block on the same times), because the generation refuses a
   * block with only some of its lessons locked (BLOCK_PARTLY_LOCKED). The
   * answer says `lockedByMove` and names the lessons it locked; a card put
   * where it stood locks nothing.
   *
   * AN UNDO LEAVES BEHIND what the move took in. A card that landed beside a
   * lesson of its block answers it in `joined`, with the owner it had; the
   * undo names it in `leave`, so it may stand with the card without the card
   * being stale, and it gets that owner back where the card leaves it.
   *
   * The UPDATE is held to the slot the card was read in, so a member moved by
   * someone else between the read and the write refuses the card as stale.
   * Then per member what the PATCH does after its write: the published
   * calendar, the ämnesfördelning on a new day, the change log, and one
   * notice per member whose published lessons moved.
   *
   * A BLOCK ON ANOTHER'S TIMES MOVES WITH IT (same-times.ts): a term split's
   * spring card at the autumn card's day and clock — in its own weeks, one
   * lesson per post of its block — is moved with it, judged by the same clash
   * check and answered among `lessons` and by id in `followed`, so the
   * generator's "the spring at the autumn's times" holds after a hand edit
   * too. A card that does not stand there whole stays where it is; the block
   * it leaves is the school's to put back, as a block split by hand is. Its
   * lessons keep their owners and no lesson of its block joins it. An undo
   * names what the move took (`follow`): a move that took nothing must not
   * take the other card back with it from where it landed beside it.
   *
   * A POST ALONE IN ITS BLOCK ON ANOTHER'S TIMES IS A CARD OF ONE LESSON: a
   * term split with one subject (hemkunskap, 6A:1 in the first period and 6A:2
   * in the second) has a block per half with one post each, and each of the
   * first half's lessons is a card that takes the second half's lesson at its
   * day and clock along. One lesson of any other block is NOT_A_BLOCK_CARD: a
   * block with other posts, or one on nobody's times, has no card of one.
   *
   * The card's lessons are locked before they are read, and the other card's
   * once they are found, so two administrators dragging the autumn's card
   * and the spring's at the same moment lock them in opposite orders.
   * Postgres aborts one (40P01): it is the 409 WRITE_CONFLICT a deadlock is
   * everywhere else, with nothing written, and the other move goes through.
   */
  async moveBlockCard(dto: MoveBlockCardDto, user: AuthenticatedUser): Promise<MoveBlockCardResult> {
    const startTime = parseTimeString(dto.startTime);
    const endTime = parseTimeString(dto.endTime);
    if (toMinutes(startTime) >= toMinutes(endTime)) {
      throw new BadRequestException({ message: 'startTime must be before endTime.', code: TIME_ORDER });
    }
    try {
      return await this.moveBlockCardWork(dto, user, startTime, endTime);
    } catch (error) {
      if (isWriteConflict(error)) throw writeConflict();
      throw error;
    }
  }

  /**
   * The rows of a card and of its block, held to COMMIT in one statement and in id order (the card move's, and the card split's before it reads the card).
   */
  async holdBlockCard(tx: PrismaClient, lessonIds: string[]): Promise<void> {
    // The card's rows held to COMMIT before they are read, so the room,
    // teacher and weeks propagated below are the ones written, not ones a
    // concurrent PATCH has since replaced. NO KEY UPDATE: calendar lessons
    // reference these rows, and FOR UPDATE would wait out every writer of
    // one (prisma.service.ts, Isolation).
    //
    // AND THE BLOCK'S OTHER LESSONS, in the same statement and in id order (g568b). The card's move takes the weekday's lunch lock when it lands in the window and writes
    // after it: the block's other lessons are locked as the block's (lockBlockWrite), the lessons that stand where the card lands or left join it or stay behind (isGenerated),
    // and a hand edit of one of those lessons holds its row BEFORE it asks for the weekday's lock, so each waited for what the other held (40P01, 4 of 4 rounds when they meet).
    // The lessons of the block's posts and of the blocks that take its times or whose times it takes (lockBlockWrite's own set) are held with the card's, and every road keeps
    // the order: the year, the rows, the weekday.
    await tx.$queryRaw`
      SELECT 1 FROM "MasterLessons" held
       WHERE held."id" IN (
         SELECT unnest(${lessonIds}::uuid[])
         UNION
         SELECT ml."id"
           FROM "MasterLessons" lead
           JOIN "TeachingRequirements" own ON own."academicYearId" = lead."academicYearId" AND own."studentGroupId" = lead."studentGroupId" AND own."subjectId" = lead."subjectId"
           JOIN "TeachingBlocks" b ON b."id" = own."blockId"
           JOIN "TeachingBlocks" linked ON linked."id" = b."id" OR linked."id" = b."sameTimesAsBlockId" OR linked."sameTimesAsBlockId" = b."id"
           JOIN "TeachingRequirements" post ON post."blockId" = linked."id"
           JOIN "MasterLessons" ml ON ml."academicYearId" = post."academicYearId" AND ml."studentGroupId" = post."studentGroupId" AND ml."subjectId" = post."subjectId" AND ml."isParked" = false
          WHERE lead."id" = ${lessonIds[0]}::uuid
       )
       ORDER BY held."id" FOR NO KEY UPDATE`;
  }

  /**
   * `moveBlockCard` inside a transaction the caller holds (as updateIn is `update`): Flera på en gång moves a card that is whole in its selection as the card it is, in
   * the one transaction, judged and locked and logged as the card's own move is. `told`: as updateIn's, the lessons whose published lessons moved or went are put on the
   * list and the classes are told once by the caller, and not once for each member here.
   */
  async moveBlockCardIn(tx: PrismaClient, dto: MoveBlockCardDto, user: AuthenticatedUser, told?: ToldResult[], reach?: { total: number }, options?: LessonWriteOptions): Promise<MoveBlockCardResult> {
    const startTime = parseTimeString(dto.startTime);
    const endTime = parseTimeString(dto.endTime);
    if (toMinutes(startTime) >= toMinutes(endTime)) {
      throw new BadRequestException({ message: 'startTime must be before endTime.', code: TIME_ORDER });
    }
    return this.moveBlockCardWork(dto, user, startTime, endTime, tx, told, reach, options);
  }

  private moveBlockCardWork(
    dto: MoveBlockCardDto,
    user: AuthenticatedUser,
    startTime: Date,
    endTime: Date,
    held?: PrismaClient,
    told?: ToldResult[],
    /** A caller that writes more than one card in its transaction adds up what they reach, and asks the school once itself (the card split, E6-5). */
    reach?: { total: number },
    options?: LessonWriteOptions,
  ): Promise<MoveBlockCardResult> {
    return this.inTransaction(user, held, async (tx) => {
      const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
      // The card's years' share of the regeneration lock before the rows are
      // held (as on create), the years read in the same statement.
      await lockYearsOfLessonsForGrundschemaEdit(tx, dto.lessonIds);
      await this.holdBlockCard(tx, dto.lessonIds);
      const select = {
        ...LESSON_SELECT,
        isGenerated: true,
        // Förlagda block: a card whose lessons a run wrote from a block's förläggning is not moved (below).
        fromPlacement: true,
        subject: { select: { name: true } },
        studentGroup: { select: { name: true } },
        school: {
          select: {
            id: true,
            timezone: true,
            // As in update(): whether the year is one R1 or R2 settles, and
            // Lärarens dag's gate.
            _count: {
              select: {
                academicYears: {
                  where: { AND: [SETTLED_CURRENT, { masterLessons: { some: { id: dto.lessonIds[0] } } }] },
                },
                ...teacherDayCounts(dto.lessonIds[0]!),
                ...placementCounts(dto.lessonIds[0]!),
                // As in update(): no travel figure, no walk asked about.
                siteTravelTimes: true,
                // As in update(): a lesson parked by hand, whose rows a move in Direkt can land on.
                masterLessons: { where: { isParked: true } },
              },
            },
          },
        },
      } satisfies Prisma.MasterLessonSelect;
      const lessons = await tx.masterLesson.findMany({
        where: { id: { in: dto.lessonIds } },
        select,
        orderBy: { id: 'asc' },
      });
      // A lesson gone since the page read it is a stale card, not a 404.
      if (lessons.length !== dto.lessonIds.length) throw blockCardStale();
      const leader = lessons[0]!;
      if (lessons.some((lesson) => lesson.academicYearId !== leader.academicYearId)) throw notABlockCard();
      // FÖRLAGDA BLOCK: a lesson Generera wrote from a block's förläggning (fromPlacement) is the förläggning's, and the next
      // Generera writes it again at the block's day and start. Moved by hand, the card would be put back without a word; refused
      // before anything is written, as one placed lesson's move is (assertPlacedLessonStands). Locking and unlocking the block
      // (lockBlock) change nothing of that and are allowed, as they are for a single placed lesson.
      if (lessons.some((lesson) => lesson.fromPlacement)) throw lessonIsPlaced();
      const slotOf = (lesson: (typeof lessons)[number]): BlockSlot => ({
        dayOfWeek: lesson.dayOfWeek,
        startTime: toHHMM(lesson.startTime),
        endTime: toHHMM(lesson.endTime),
        recurrence: lesson.recurrence,
        startDate: toDateStringOrNull(lesson.startDate),
        endDate: toDateStringOrNull(lesson.endDate),
      });
      const posts = await tx.teachingRequirement.findMany({
        where: {
          academicYearId: leader.academicYearId,
          OR: lessons.map((lesson) => ({ studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId })),
        },
        select: { studentGroupId: true, subjectId: true, blockId: true },
      });
      const blockOf = new Map(posts.map((post) => [`${post.studentGroupId}:${post.subjectId}`, post.blockId]));
      const keys = lessons.map((lesson) => `${lesson.studentGroupId}:${lesson.subjectId}`);
      const blockId = blockOf.get(keys[0]!) ?? null;
      if (blockId === null || new Set(keys).size !== keys.length || keys.some((key) => blockOf.get(key) !== blockId)) {
        throw notABlockCard();
      }
      // One block's lessons that no longer stand together, or a card that has
      // more lessons than the page named, moved or left: stale. A card moved
      // without one of its lessons would split the block unasked.
      const origin = slotOf(leader);
      const block = await readLessonBlock(tx, leader);
      const named = new Set(dto.lessonIds);
      const leaving = new Map((dto.leave ?? []).map((left) => [left.id, left.isGenerated]));
      if ([...leaving.keys()].some((id) => named.has(id))) throw notABlockCard();
      const standing = (block?.siblings ?? []).filter((sibling) => sameSlot(sibling, origin));
      if (
        lessons.some((lesson) => lesson.isParked || !sameSlot(slotOf(lesson), origin)) ||
        standing.some((sibling) => !named.has(sibling.id) && !leaving.has(sibling.id))
      ) {
        throw blockCardStale();
      }

      // The block on this one's times, or whose times it takes: its card at
      // the same day and clock, whole, moves too (see above).
      const linked = await tx.teachingBlock.findUnique({
        where: { id: blockId },
        select: { sameTimesAsBlockId: true, sameTimes: { select: { id: true } } },
      });
      const linkedId = linked?.sameTimesAsBlockId ?? linked?.sameTimes[0]?.id ?? null;
      // A card of one lesson is a post alone in its block on another's times,
      // or whose times another takes (see above); any other block's card has
      // a lesson of each member standing there, and one lesson is not it.
      if (lessons.length === 1 && ((block?.otherPosts ?? 0) > 0 || linkedId === null)) throw notABlockCard();
      const linkedPosts = linkedId
        ? await tx.teachingRequirement.findMany({
            where: { blockId: linkedId },
            select: { studentGroupId: true, subjectId: true },
          })
        : [];
      const standingThere =
        linkedPosts.length === 0
          ? []
          : await tx.masterLesson.findMany({
              where: {
                academicYearId: leader.academicYearId,
                isParked: false,
                dayOfWeek: leader.dayOfWeek,
                startTime: leader.startTime,
                endTime: leader.endTime,
                OR: linkedPosts.map((post) => ({ studentGroupId: post.studentGroupId, subjectId: post.subjectId })),
              },
              select: { id: true, studentGroupId: true, subjectId: true },
            });
      const wholeThere =
        standingThere.length === linkedPosts.length &&
        new Set(standingThere.map((lesson) => `${lesson.studentGroupId}:${lesson.subjectId}`)).size === linkedPosts.length;
      // Named by an undo: exactly what its move took, or the card is stale.
      const follow = dto.follow;
      if (
        follow !== undefined &&
        follow.length > 0 &&
        (!wholeThere || follow.length !== standingThere.length || standingThere.some((lesson) => !follow.includes(lesson.id)))
      ) {
        throw blockCardStale();
      }
      let followers: typeof lessons = [];
      if (wholeThere && standingThere.length > 0 && (follow === undefined || follow.length > 0)) {
        const followerIds = standingThere.map((lesson) => lesson.id);
        await tx.$queryRaw`
          SELECT 1 FROM "MasterLessons" WHERE "id" = ANY(${followerIds}::uuid[]) FOR NO KEY UPDATE`;
        followers = await tx.masterLesson.findMany({ where: { id: { in: followerIds } }, select, orderBy: { id: 'asc' } });
        // One slot at the card's day and clock, its own weeks: a card, as it
        // stood once it was locked.
        const slot = followers[0] ? slotOf(followers[0]) : null;
        const atOrigin = (lesson: (typeof lessons)[number]) =>
          lesson.dayOfWeek === origin.dayOfWeek &&
          toHHMM(lesson.startTime) === origin.startTime &&
          toHHMM(lesson.endTime) === origin.endTime;
        if (
          followers.length !== followerIds.length ||
          followers.some((lesson) => lesson.isParked || !atOrigin(lesson) || !sameSlot(slotOf(lesson), slot!))
        ) {
          if (follow !== undefined) throw blockCardStale();
          followers = [];
        }
      }
      const moving = [...lessons, ...followers];
      const movingIds = moving.map((lesson) => lesson.id);
      // The published rows of every lesson of the card, in id order, before the first lesson's are written (hold-lesson-rows.ts).
      if (dto.propagate !== false) await holdRowsOfLessons(tx, mode, movingIds);

      const rosters = await rostersOfYear(tx, user, leader.academicYearId, {
        settledCurrent: leader.school._count.academicYears > 0,
      });
      const placed: DayLesson[] = moving.map((lesson) => ({ ...lesson, startTime, endTime }));
      // The one judge (lesson-judge.ts), asked of the card as one move: every member held to the clash rule with
      // the card's movers out of where they stood and laid where they go, and to the board's and the other schools'
      // rules at the day and clock they land on. A card dropped where it stood moves nothing, and is asked nothing
      // of the board.
      const verdicts = await judgeLessons(
        tx,
        this,
        { academicYearId: leader.academicYearId, schoolId: leader.school.id, basis: rosters, ...placedOfYear(tx, placedCounted(leader.school._count), leader.academicYearId, leader.school.id) },
        moving.map((lesson, index) => ({
          lesson: { id: lesson.id, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId },
          candidate: {
            dayOfWeek: dto.dayOfWeek,
            startMinutes: toMinutes(startTime),
            endMinutes: toMinutes(endTime),
            teacherId: lesson.teacherId,
            coTeacherId: lesson.coTeacherId,
            roomId: lesson.roomId,
            extraGroupIds: lesson.extraGroups.map((entry) => entry.studentGroupId),
            studentIds: lesson.participants.map((entry) => entry.studentId),
            recurrence: lesson.recurrence,
            startDate: lesson.startDate,
            endDate: lesson.endDate,
          },
          stands: {
            dayOfWeek: lesson.dayOfWeek,
            startMinutes: toMinutes(lesson.startTime),
            endMinutes: toMinutes(lesson.endTime),
            teacherId: lesson.teacherId,
            coTeacherId: lesson.coTeacherId,
            roomId: lesson.roomId,
            extraGroupIds: lesson.extraGroups.map((entry) => entry.studentGroupId),
            recurrence: lesson.recurrence,
            startDate: lesson.startDate,
            endDate: lesson.endDate,
          },
          excludeIds: movingIds,
          alongside: placed.slice(index + 1),
        })),
        { forWrite: true },
      );
      const refused = moving.flatMap((lesson, index) =>
        verdicts[index]!.ok
          ? []
          : [{ requirement: requirementName(lesson.subject.name, lesson.studentGroup.name), verdict: verdicts[index]! }],
      );
      if (refused.length > 0) throw lessonRefusedConflict(refused);

      const { count } = await tx.masterLesson.updateMany({
        where: {
          id: { in: dto.lessonIds },
          dayOfWeek: leader.dayOfWeek,
          startTime: leader.startTime,
          endTime: leader.endTime,
          recurrence: leader.recurrence,
          startDate: leader.startDate,
          endDate: leader.endDate,
          isParked: false,
        },
        data: { dayOfWeek: dto.dayOfWeek, startTime, endTime },
      });
      if (count !== lessons.length) throw blockCardStale();
      const follower = followers[0];
      if (follower) {
        const { count: followed } = await tx.masterLesson.updateMany({
          where: {
            id: { in: followers.map((lesson) => lesson.id) },
            dayOfWeek: follower.dayOfWeek,
            startTime: follower.startTime,
            endTime: follower.endTime,
            recurrence: follower.recurrence,
            startDate: follower.startDate,
            endDate: follower.endDate,
            isParked: false,
          },
          data: { dayOfWeek: dto.dayOfWeek, startTime, endTime },
        });
        if (followed !== followers.length) throw blockCardStale();
      }
      // Lessons of the block the card lands beside — a member moved there
      // alone before — join it, as a single lesson moved onto a card does: the
      // card's owner, when its lessons agree on one. Without it the block
      // stands whole on the board while the next generation refuses it as
      // partly locked for an owner nothing on screen shows.
      const landing: BlockSlot = { ...origin, dayOfWeek: dto.dayOfWeek, startTime: dto.startTime, endTime: dto.endTime };
      const owner = lessons.every((lesson) => lesson.isGenerated)
        ? true
        : lessons.every((lesson) => !lesson.isGenerated)
          ? false
          : null;
      const besideLanding = (block?.siblings ?? []).filter(
        (sibling) => !named.has(sibling.id) && sameSlot(sibling, landing),
      );
      const joining = besideLanding.filter((sibling) => owner !== null && sibling.isGenerated !== owner);
      // The lessons whose owner this write changes without moving them: told of as well (g465 L-2), or a collaborator's board keeps showing them as the engine's.
      const ownerChanged = new Set(joining.map((sibling) => sibling.id));
      if (joining.length > 0) {
        await tx.masterLesson.updateMany({
          where: { id: { in: joining.map((sibling) => sibling.id) } },
          data: { isGenerated: owner! },
        });
      }
      // The lessons an undo leaves where the card stood get the owner they
      // had before the move it undoes took them in.
      for (const isGenerated of [true, false]) {
        const restored = standing.filter(
          (sibling) => leaving.get(sibling.id) === isGenerated && sibling.isGenerated !== isGenerated,
        );
        if (restored.length > 0) {
          for (const sibling of restored) ownerChanged.add(sibling.id);
          await tx.masterLesson.updateMany({
            where: { id: { in: restored.map((sibling) => sibling.id) } },
            data: { isGenerated },
          });
        }
      }

      let propagatedLessons = 0;
      let removedCalendarLessons = 0;
      let removedWithDayWork = 0;
      // The members of a card take the same class's break at the same hour: told once for the card.
      const warnings: LessonWarning[] = [...lunchWarningsOf(verdicts), ...dayRuleWarningsOf(verdicts)];
      // The school's sites, once for the card, and the walks of all its members at once, below.
      const sites = leader.school._count.siteTravelTimes > 0 ? await readSiteMap(tx, leader.school.id) : EMPTY_SITE_MAP;
      const movedMembers: LessonRecord[] = [];
      const results: MasterLessonResult[] = [];
      const notices: { lesson: (typeof lessons)[number]; after: MasterLessonResult }[] = [];
      for (const lesson of moving) {
        // A member that moves loses an exemption it carried (MasterLessons_exemption_ends): the card is judged against every rule, asked of
        // no one's yes, and an exemption is for the time it was given for. The row the trigger wrote is not read back here, so it is said here.
        const endedRules = sameSlot(landing, origin) ? [] : exemptionsOf(lesson.exemptFrom);
        const updated = { ...lesson, dayOfWeek: dto.dayOfWeek, startTime, endTime, ...(endedRules.length > 0 ? { exemptFrom: [] } : {}) };
        if (endedRules.length > 0) warnings.push({ code: EXEMPTION_ENDED, params: { rules: endedRules.join(',') } });
        const { moved, removed, lostDayOperations } =
          dto.propagate === false || mode === 'DRAFT'
            ? { moved: 0, removed: 0, lostDayOperations: [] as LostDayOperation[] }
            : await propagateTemplateChange(tx, lesson, updated, {
                timezone: lesson.school.timezone,
                schoolId: lesson.school.id,
                academicYearId: lesson.academicYearId,
              });
        propagatedLessons += moved;
        removedCalendarLessons += removed;
        removedWithDayWork += lostDayOperations.length;
        if (dto.dayOfWeek !== lesson.dayOfWeek) {
          warnings.push(...(await this.distributionWarnings(tx, requireSchoolId(user), updated)));
        }
        movedMembers.push(updated);
        const after = toResult(updated);
        await this.writeChangeLog(tx, {
          schoolId: lesson.school.id,
          academicYearId: lesson.academicYearId,
          masterLessonId: lesson.id,
          actorId: user.userId ?? null,
          action: 'UPDATE',
          before: toResult(lesson),
          after,
        });
        results.push(after);
        if (moved > 0 || removed > 0) notices.push({ lesson, after });
      }
      // As update(): a card whose move reached published lessons asks the school first, once, and the throw takes the whole card back.
      if (reach) reach.total += propagatedLessons + removedCalendarLessons;
      else
        await requireDirectReachAnswered(tx, {
          academicYearId: leader.academicYearId,
          mode,
          reached: propagatedLessons + removedCalendarLessons,
        });
      // Låset vid en flytt (E4, beslut 2): the block the card belongs to is the school's now, and locked whole (lockBlock's own write), or the
      // next generation lays it again; a card put where it stood is no move. The lessons it locks are the block's other cards too: the generation
      // refuses a block with only some of its lessons locked.
      const locked = sameSlot(landing, origin) ? [] : (await this.lockBlockWrite(tx, user, { blockId, isLocked: true })).targets;
      const lockedIds = new Set(locked.map((lesson) => lesson.id));
      // Lärarens dag once for the card, over every member's teachers: the
      // move is one, and so are its reads of the rules and of the week,
      // however many members it has. Each member goes with its name, read
      // with the card, so a warning says which member's teacher it means. A
      // card put back where it stood moves nobody's day and asks nothing.
      if (!sameSlot(landing, origin)) {
        warnings.push(
          ...(await this.teacherDayWarnings(
            tx,
            user,
            teacherDayGateOf(leader.school._count),
            leader.academicYearId,
            moving.map((lesson) => ({
              id: lesson.id,
              teacherId: lesson.teacherId,
              coTeacherId: lesson.coTeacherId,
              requirement: requirementName(lesson.subject.name, lesson.studentGroup.name),
            })),
            moving.flatMap((lesson) => [lesson.teacherId, lesson.coTeacherId]),
          )),
        );
      }

      warnings.push(...(await this.travelWarnings(tx, rosters, sites, movedMembers)));
      // As update(): the card's rows moved in Direkt onto a parked lesson's, asked once for the card.
      if (!options?.parkedByCaller && propagatedLessons > 0 && leader.school._count.masterLessons > 0) {
        warnings.push(...(await parkedRowsWarnings(tx, user, { academicYearId: leader.academicYearId, movedLessonIds: movedMembers.map((lesson) => lesson.id) })));
      }
      // The lesson a rast asks before it, of the whole card as one move: every lesson of it stood on the leader's time.
      if (!sameSlot(landing, origin) && !options?.rastByCaller) {
        const stood = { dayOfWeek: leader.dayOfWeek, startMinutes: toMinutes(leader.startTime), endMinutes: toMinutes(leader.endTime) };
        warnings.push(...(await rastBeforeWarnings(tx, user, leader.academicYearId, results, new Map(results.map((moved) => [moved.id, stood])))));
      }

      this.logger.log(
        `Block card moved [block=${blockId}, lessons=${lessons.length}, followed=${followers.length}, propagated=${propagatedLessons}, removed=${removedCalendarLessons}]`,
      );
      this.announce(
        tx,
        leader.school.id,
        mode,
        [...new Set([...results.map((moved) => moved.id), ...lockedIds, ...ownerChanged])],
      );
      // As update() tells a class its published lessons moved: one notice per
      // member, to the roster attending it, about its own subject. A caller that writes many lessons in one transaction (Flera på en gång) tells every person
      // once for all of them, as updateIn's `told` says, and the members are put on its list.
      const taughtBefore = (lesson: (typeof lessons)[number]) => [lesson.teacherId, lesson.coTeacherId];
      if (told) told.push(...notices.map(({ lesson, after }) => ({ ...after, taughtBefore: taughtBefore(lesson) })));
      else for (const { lesson, after } of notices) {
        const recipients = await this.notifications.recipientsForLessons(tx, [
          {
            subjectId: after.subjectId,
            groupIds: [lesson.studentGroupId, ...after.extraGroupIds],
            participantIds: after.studentIds,
          },
        ]);
        await this.notifications.notifyUsers(tx, {
          schoolId: lesson.school.id,
          userIds: recipients,
          type: 'SCHEDULE_CHANGED',
          children: await this.notifications.childrenToName(tx, recipients),
          meta: {
            subjectName: lesson.subject.name,
            dayOfWeek: after.dayOfWeek,
            startTime: after.startTime,
            endTime: after.endTime,
          },
        });
      }
      if (!told) {
        const changes = notices.map(({ lesson, after }) => taughtChange(after.id, after, taughtBefore(lesson)));
        await tellTeachers(tx, this.notifications, { schoolId: leader.school.id, actorId: user.userId, changes });
      }
      return {
        lessons: results.map((moved) => (lockedIds.has(moved.id) ? { ...moved, isLocked: true } : moved)),
        propagatedLessons,
        removedCalendarLessons,
        removedWithDayWork,
        warnings,
        joined: besideLanding.map((sibling) => ({ id: sibling.id, isGenerated: sibling.isGenerated })),
        followed: followers.map((lesson) => lesson.id),
        lockedLessonIds: [...lockedIds],
        ...(lockedIds.size > 0 ? { lockedByMove: true as const } : {}),
      };
    });
  }

  /**
   * Locks or unlocks a parallel block's lessons: every lesson of every member,
   * or the ones `lessonIds` names among them.
   *
   * WHOLE BLOCKS, because the generation refuses a block with some lessons
   * locked while the rest are still to place (BLOCK_PARTLY_LOCKED): a lock on
   * one card of a block would only move the refusal to the next generation.
   * And a block on another's times takes that block with it, either way
   * round: the generation writes the one at the other's times and refuses
   * the two with only one locked (BLOCK_SAME_TIMES_PARTLY_LOCKED), so a term
   * split's autumn and spring are locked as one.
   * The placed lessons only: a lesson on the tray is no placement to keep,
   * and while one is there its post still has a lesson to place, which the
   * answer's `parked` says.
   *
   * A lock changes no slot, so nothing is held against the week and the
   * published calendar has nothing to follow; the change log has a row per
   * lesson whose lock changed, and only those are answered, for the undo.
   */
  async lockBlock(dto: LockBlockDto, user: AuthenticatedUser): Promise<LockBlockResult> {
    return this.prisma.withRls(user, async (tx) => {
      const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
      const { block, targets, parked } = await this.lockBlockWrite(tx, user, dto);
      if (targets.length > 0) {
        this.logger.log(`Block ${dto.isLocked ? 'locked' : 'unlocked'} [block=${block.id}, lessons=${targets.length}]`);
        this.announce(
          tx,
          block.schoolId,
          mode,
          targets.map((lesson) => lesson.id),
        );
      }
      return { blockId: block.id, isLocked: dto.isLocked, lessonIds: targets.map((lesson) => lesson.id), parked };
    });
  }

  /** `lockBlock` inside a transaction the caller holds (as moveBlockCardIn is `moveBlockCard`): what the undo of a card's move does to the lock the move put on its block. */
  async lockBlockIn(tx: PrismaClient, dto: LockBlockDto, user: AuthenticatedUser): Promise<LockBlockResult> {
    const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
    const { block, targets, parked } = await this.lockBlockWrite(tx, user, dto);
    if (targets.length > 0) {
      this.logger.log(`Block ${dto.isLocked ? 'locked' : 'unlocked'} [block=${block.id}, lessons=${targets.length}]`);
      this.announce(tx, block.schoolId, mode, targets.map((lesson) => lesson.id));
    }
    return { blockId: block.id, isLocked: dto.isLocked, lessonIds: targets.map((lesson) => lesson.id), parked };
  }

  /**
   * lockBlock's reads and writes inside the caller's transaction, the grundschema write already entered: the lessons whose lock changes are
   * written, each with its change-log row, and answered. Not announced: the caller says what changed (lockBlock, and the block card's move,
   * which locks the block it moved a card of).
   */
  private async lockBlockWrite(
    tx: PrismaClient,
    user: AuthenticatedUser,
    dto: Pick<LockBlockDto, 'blockId' | 'isLocked' | 'lessonIds'>,
  ): Promise<{ block: { id: string; schoolId: string; academicYearId: string }; targets: LessonRecord[]; parked: number }> {
    const posts = { select: { studentGroupId: true, subjectId: true } } as const;
    const block = await tx.teachingBlock.findUnique({
      where: { id: dto.blockId },
      select: {
        id: true,
        schoolId: true,
        academicYearId: true,
        requirements: posts,
        sameTimesAs: { select: { requirements: posts } },
        sameTimes: { select: { requirements: posts } },
      },
    });
    if (!block) throw new NotFoundException({ message: 'Blocket finns inte.', code: BLOCK_NOT_FOUND });
    await lockYearForGrundschemaEdit(tx, block.academicYearId);
    const members = [
      ...block.requirements,
      ...(block.sameTimesAs?.requirements ?? []),
      ...block.sameTimes.flatMap((linked) => linked.requirements),
    ];
    const all =
      members.length === 0
        ? []
        : await tx.masterLesson.findMany({
            where: {
              academicYearId: block.academicYearId,
              OR: members.map((post) => ({
                studentGroupId: post.studentGroupId,
                subjectId: post.subjectId,
              })),
            },
            select: LESSON_SELECT,
          });
    // The placed lessons only. A lesson on the tray is neither sent to the
    // engine nor counted against its post, so a lock on it would keep it on
    // the tray through the next generation beside the lesson the engine
    // places for it; it is counted instead, and the page says so.
    const lessons = all.filter((lesson) => !lesson.isParked);
    const parked = all.length - lessons.length;
    if (dto.lessonIds) {
      const ofBlock = new Set(lessons.map((lesson) => lesson.id));
      if (dto.lessonIds.some((id) => !ofBlock.has(id))) {
        throw new BadRequestException({ message: 'lessonIds: varje lektion måste höra till blockets poster.', code: REQUEST_NOT_VALID, params: { reason: 'LESSON_NOT_OF_BLOCK' } });
      }
    }
    const named = dto.lessonIds ? new Set(dto.lessonIds) : null;
    const targets = lessons.filter(
      (lesson) => (named === null || named.has(lesson.id)) && lesson.isLocked !== dto.isLocked,
    );
    if (targets.length > 0) {
      await tx.masterLesson.updateMany({
        where: { id: { in: targets.map((lesson) => lesson.id) } },
        data: { isLocked: dto.isLocked },
      });
      for (const lesson of targets) {
        await this.writeChangeLog(tx, {
          schoolId: block.schoolId,
          academicYearId: block.academicYearId,
          masterLessonId: lesson.id,
          actorId: user.userId ?? null,
          action: 'UPDATE',
          before: toResult(lesson),
          after: toResult({ ...lesson, isLocked: dto.isLocked }),
        });
      }
    }
    return { block: { id: block.id, schoolId: block.schoolId, academicYearId: block.academicYearId }, targets, parked };
  }

  /**
   * The walks between sites a new teacher of some lessons would have too little time for, before any lesson is written (Pröva en överlämning): the day is read as it stands, with the lessons
   * given as they would stand, and only the new teacher's own walks are asked, since the pupils' stood before the change. Each walk is said once, with its weekday: both of its lessons may be
   * going over, and the list is of the whole week.
   */
  async walksAfterTeacherChange(tx: PrismaClient, basis: RosterBasis, schoolId: string, teacherId: string, lessons: readonly LessonAsItWouldStand[]): Promise<TravelWarning[]> {
    if (lessons.length === 0) return [];
    const map = await readSiteMap(tx, schoolId);
    const walks = await this.travelWarnings(tx, basis, map, lessons, { teacherId, lessons: new Map(lessons.map((lesson) => [lesson.id, lesson])) });
    return walks.filter((walk) => walk.params.party === 'TEACHER');
  }

  /**
   * TRAVEL_TIME_SHORT (travel-warnings.ts): the walks between sites the
   * edited lessons are one end of, that their day as the edit leaves it has
   * too little time for. Read after the write, under the caller's RLS: the
   * edited lessons are in the day as they now stand.
   *
   * The caller hands in the school's sites (readSiteMap), or the empty map
   * when a count it already made says there is no travel figure: a school
   * with none asks nothing here, and neither does a lesson whose room stands
   * on no site, since an unknown walk is no walk. One read of the day for
   * every edited lesson of it — a block card's members share their year and
   * their weekday — and a walk named by two members is said once. The pupils
   * are read through the year's basis and rosterOf, as the clash check reads
   * them, so a hand edit is held to the pupils the clash check holds it to.
   */
  private async travelWarnings(
    tx: PrismaClient,
    basis: RosterBasis,
    map: SiteMap,
    edited: ReadonlyArray<Pick<LessonRecord, 'id' | 'academicYearId' | 'dayOfWeek' | 'roomId' | 'isParked'>>,
    as?: { teacherId: string; lessons: ReadonlyMap<string, LessonAsItWouldStand> },
  ): Promise<TravelWarning[]> {
    if (!hasTravel(map)) return [];
    const targets = edited.filter(
      (lesson) => !lesson.isParked && lesson.roomId !== null && map.siteOfRoom.has(lesson.roomId),
    );
    const found: Array<FoundWalk & { dayOfWeek: number }> = [];
    for (const key of new Set(targets.map((lesson) => `${lesson.academicYearId}|${lesson.dayOfWeek}`))) {
      const [academicYearId, dayOfWeek] = key.split('|') as [string, string];
      const read = await tx.masterLesson.findMany({
        where: { academicYearId, dayOfWeek: Number(dayOfWeek), isParked: false },
        select: {
          id: true,
          teacherId: true,
          coTeacherId: true,
          roomId: true,
          studentGroupId: true,
          startTime: true,
          endTime: true,
          recurrence: true,
          startDate: true,
          endDate: true,
          subjectId: true,
          subject: { select: { name: true } },
          extraGroups: { select: { studentGroupId: true } },
          participants: { select: { studentId: true } },
        },
      });
      const rows = as
        ? read.map((row) => {
            const stands = as.lessons.get(row.id);
            return stands ? { ...row, teacherId: stands.teacherId, coTeacherId: stands.coTeacherId, startDate: stands.startDate } : row;
          })
        : read;
      const groupIds = new Set(rows.flatMap((row) => [row.studentGroupId, ...row.extraGroups.map((g) => g.studentGroupId)]));
      const teacherIds = [...new Set(rows.flatMap((row) => [row.teacherId, row.coTeacherId]))].filter(
        (id): id is string => id !== null,
      );
      const [{ membersOf, halves, replaced, kept }, groups, teachers] = await Promise.all([
        this.rosterOf(tx, basis, groupIds, { subjectIds: [...new Set(rows.map((row) => row.subjectId))], academicYearId }),
        tx.studentGroup.findMany({ where: { id: { in: [...groupIds] } }, select: { id: true, name: true } }),
        tx.user.findMany({ where: { id: { in: teacherIds } }, select: { id: true, firstName: true, lastName: true } }),
      ]);
      const halfPairKeys = new Set(
        halfPairs(halves, membersOf, groupsOfPupils(membersOf)).map(([a, b]) => `${a}:${b}`),
      );
      const replacingOf = replacingBySubject(replaced);
      const day = rows.map((row): TravelDayLesson => {
        const attending = [row.studentGroupId, ...row.extraGroups.map((g) => g.studentGroupId)];
        // Ersättande grupper: a replacing group's members are not on the
        // class's lessons in its subject, and walk to nothing from them.
        const named = new Set(row.participants.map((p) => p.studentId));
        const fromGroups = new Set(attending.flatMap((groupId) => [...(membersOf.get(groupId) ?? [])]));
        const keptBy = kept.has(row.studentGroupId) ? row.studentGroupId : undefined;
        const scope = { subjectId: row.subjectId, groupIds: attending, ...(keptBy === undefined ? {} : { keptBy }) };
        const elsewhere = replacedPupils(fromGroups, scope, named, replacingOf, membersOf);
        // The replacing groups that take pupils off it, whose half pairs
        // (class-halves.ts) say nothing about its pupils: only when every
        // member of theirs leaves it, so not beside a replacing group on the
        // lesson or a teaching group that keeps some of them on.
        const forSubject = replacingOf.get(row.subjectId) ?? [];
        const leftOut = new Set(
          keptBy !== undefined || forSubject.some((groupId) => attending.includes(groupId))
            ? []
            : forSubject.filter((groupId) => !attending.includes(groupId)),
        );
        return {
          id: row.id,
          start: toMinutes(row.startTime),
          end: toMinutes(row.endTime),
          roomId: row.roomId,
          subjectName: row.subject.name,
          teacherIds: [row.teacherId, row.coTeacherId].filter((id): id is string => id !== null && (!as || id === as.teacherId)),
          groupIds: attending,
          pupils: new Set([...[...fromGroups].filter((pupil) => !elsewhere.has(pupil)), ...named]),
          ...(leftOut.size > 0 ? { leftOut } : {}),
          weeks: {
            recurrence: row.recurrence,
            startDate: toDateStringOrNull(row.startDate),
            endDate: toDateStringOrNull(row.endDate),
          },
        };
      });
      const groupName = new Map(groups.map((group) => [group.id, group.name]));
      const teacherName = new Map(teachers.map((t) => [t.id, `${t.firstName} ${t.lastName}`.trim()]));
      const weeksOf = new Map(rows.map((row) => [row.id, row]));
      const context = {
        map,
        weeksMeet: (a: TravelDayLesson, b: TravelDayLesson) => weeksCanOverlap(weeksOf.get(a.id)!, weeksOf.get(b.id)!),
        halvesPair: (a: string, b: string): boolean => halfPairKeys.has(a < b ? `${a}:${b}` : `${b}:${a}`),
        teacherName: (id: string) => teacherName.get(id) ?? '',
        groupName: (id: string) => groupName.get(id) ?? '',
      };
      for (const lesson of targets.filter((l) => `${l.academicYearId}|${l.dayOfWeek}` === key)) {
        const target = day.find((row) => row.id === lesson.id);
        if (target) found.push(...travelWalksOf(context, target, day).map((walk) => ({ ...walk, dayOfWeek: Number(dayOfWeek) })));
      }
    }
    // The same sentence is said once. Of a change of teacher so is the same walk: found from its other end it names the other lesson, and reads as a second one.
    const seen = new Set<string>();
    return found.flatMap(({ warning, fromLessonId, toLessonId, dayOfWeek }): TravelWarning[] => {
      const params = as ? { ...warning.params, dayOfWeek } : warning.params;
      const keys = [JSON.stringify(params), ...(as ? [`${params.party}|${params.name}|${fromLessonId}|${toLessonId}`] : [])];
      const said = keys.some((key) => seen.has(key));
      for (const key of keys) seen.add(key);
      return said ? [] : [{ ...warning, params }];
    });
  }

  /**
   * The timplanspost behind a lesson, by its own key (läsår, class, subject):
   * its distribution, its subject's default and the two names it is called
   * by, joined in ONE statement (see distributionWarnings), and since delade
   * lektioner its own figures and whether it has a share, in the same one —
   * an EXISTS on an indexed column, not a statement of its own. Null for a
   * post the caller cannot see, or a lesson no post answers.
   */
  private async postOf(tx: PrismaClient, lesson: Pick<PostLesson, 'academicYearId' | 'studentGroupId' | 'subjectId'>): Promise<DistributionPost | null> {
    // A Ta in asks for the post of each lesson it writes; the post (its rules, its names, whether its lessons are shared) is what nothing a Ta in writes changes (write-batch.ts).
    const batch = batchOf(tx);
    if (!batch) return this.readPost(tx, lesson);
    // Every post of the year in one read, answered by the class and the subject: each lesson of a Ta in is a post of its own, and a read for each is what this takes out.
    const posts = await batch.once(`posts|${lesson.academicYearId}`, async () => {
      const rows = await this.readPosts(tx, lesson.academicYearId);
      return new Map(rows.map((row) => [`${row.studentGroupId}|${row.subjectId}`, row]));
    });
    return posts.get(`${lesson.studentGroupId}|${lesson.subjectId}`) ?? null;
  }

  /** Each of the classes with its post in the lesson's subject, by postOf: one statement a class, and in a Ta in one for the year. */
  private async postsOf(tx: PrismaClient, lesson: PostLesson, classes: readonly string[] = classesAnswered(lesson)): Promise<ClassPost[]> {
    const posts: ClassPost[] = [];
    for (const studentGroupId of classes) posts.push({ studentGroupId, post: await this.postOf(tx, { ...lesson, studentGroupId }) });
    return posts;
  }

  private async readPosts(tx: PrismaClient, academicYearId: string): Promise<Array<DistributionPost & { studentGroupId: string; subjectId: string }>> {
    return tx.$queryRaw<Array<DistributionPost & { studentGroupId: string; subjectId: string }>>`
      SELECT r."ownDistribution", r."maxLessonsPerDay", r."minDaysBetween",
             s."maxLessonsPerDay" AS "subjectMaxLessonsPerDay",
             s."minDaysBetween" AS "subjectMinDaysBetween",
             s."name" AS "subjectName", g."name" AS "groupName",
             r."id", r."teacherId", r."coTeacherId", r."lessonsPerWeek",
             r."minutesPerLesson", r."lessonLengths", r."studentGroupId", r."subjectId",
             EXISTS (
               SELECT 1 FROM "TeachingRequirementShares" sh WHERE sh."requirementId" = r."id"
             ) AS "shared",
             EXISTS (
               SELECT 1 FROM "TeacherHandoverPosts" h WHERE h."requirementId" = r."id"
             ) AS "handedOver"
        FROM "TeachingRequirements" r
        JOIN "Subjects" s ON s."id" = r."subjectId"
        JOIN "StudentGroups" g ON g."id" = r."studentGroupId"
       WHERE r."academicYearId" = ${academicYearId}::uuid`;
  }

  private async readPost(tx: PrismaClient, lesson: Pick<PostLesson, 'academicYearId' | 'studentGroupId' | 'subjectId'>): Promise<DistributionPost | null> {
    const [post] = await tx.$queryRaw<DistributionPost[]>`
      SELECT r."ownDistribution", r."maxLessonsPerDay", r."minDaysBetween",
             s."maxLessonsPerDay" AS "subjectMaxLessonsPerDay",
             s."minDaysBetween" AS "subjectMinDaysBetween",
             s."name" AS "subjectName", g."name" AS "groupName",
             r."id", r."teacherId", r."coTeacherId", r."lessonsPerWeek",
             r."minutesPerLesson", r."lessonLengths",
             EXISTS (
               SELECT 1 FROM "TeachingRequirementShares" sh WHERE sh."requirementId" = r."id"
             ) AS "shared",
             EXISTS (
               SELECT 1 FROM "TeacherHandoverPosts" h WHERE h."requirementId" = r."id"
             ) AS "handedOver"
        FROM "TeachingRequirements" r
        JOIN "Subjects" s ON s."id" = r."subjectId"
        JOIN "StudentGroups" g ON g."id" = r."studentGroupId"
       WHERE r."academicYearId" = ${lesson.academicYearId}::uuid
         AND r."studentGroupId" = ${lesson.studentGroupId}::uuid
         AND r."subjectId" = ${lesson.subjectId}::uuid`;
    return post ?? null;
  }

  /**
   * DELADE LEKTIONER: the shared post's teachers this edit leaves off their
   * share, as warnings (share-warnings.ts) — the lesson's teacher after the
   * edit, and `previousTeacherId`, the one a teacher change took it from.
   *
   * NOTHING FOR A POST WITHOUT A SHARE, which is every post until a school
   * splits one: postOf's `shared` is false, and no statement is sent. A
   * shared post costs two — its shares, and its placed lessons with their
   * teachers — under the caller's RLS like the rest. A lesson on the tray
   * occupies nothing and changes no count that matters (a week short of a
   * lesson tells only a teacher over their share), so it asks nothing.
   */
  private async shareWarnings(
    tx: PrismaClient,
    lesson: PostLesson & { teacherId: string | null; dayOfWeek: number; endDate: Date | null },
    posts: readonly ClassPost[],
    previousTeacherId: string | null,
  ): Promise<ShareWarning[]> {
    const warnings: ShareWarning[] = [];
    for (const { studentGroupId, post } of posts) {
      if (!lesson.isParked && post?.shared) warnings.push(...(await this.shareWarningsOfPost(tx, lesson, studentGroupId, post, previousTeacherId)));
    }
    return warnings;
  }

  /** The shared post of `studentGroupId`, the lesson's own class or one it is read with. */
  private async shareWarningsOfPost(
    tx: PrismaClient,
    lesson: PostLesson & { teacherId: string | null; dayOfWeek: number; endDate: Date | null },
    studentGroupId: string,
    post: DistributionPost,
    previousTeacherId: string | null,
  ): Promise<ShareWarning[]> {
    const shares = await storedSharesOf(tx, post.id);
    // A Ta in counts a post's week over the year it holds in memory (write-batch.ts), the lessons it has written included; a hand edit reads the post's lessons.
    const batch = batchOf(tx);
    const week = batch
      ? await batch.postWeek(lesson.academicYearId, studentGroupId, lesson.subjectId, () => readYearLessons(tx, lesson.academicYearId))
      : await tx.masterLesson.findMany({
          where: postLessonsWhere(lesson, studentGroupId),
          select: { id: true, teacherId: true, dayOfWeek: true, recurrence: true, startDate: true, endDate: true },
        });
    const name = requirementName(post.subjectName, post.groupName);
    // Överlämningen: a half before its date counts as the successor's place, in the week and as the teacher asked about.
    const history = post.handedOver
      ? new HandoverHistory(
          [{ id: post.id, studentGroupId, subjectId: lesson.subjectId, teacherId: post.teacherId, coTeacherId: post.coTeacherId }],
          await readHandoverEntries(tx, [post.id]),
        )
      : HandoverHistory.NONE;
    const asNow = (teacherId: string | null, row: { dayOfWeek: number; endDate: Date | null }): string | null =>
      history.seenAsNow({ studentGroupId, subjectId: lesson.subjectId, teacherId, dayOfWeek: row.dayOfWeek, endDate: row.endDate }).teacherId;
    const teacherNow = asNow(lesson.teacherId, lesson);
    const previousNow = asNow(previousTeacherId, lesson);
    return shareBreaches(
      {
        teacherId: post.teacherId,
        coTeacherId: post.coTeacherId,
        lessonsPerWeek: post.lessonsPerWeek,
        minutesPerLesson: post.minutesPerLesson,
        lessonLengths: post.lessonLengths,
        shares,
      },
      week.map((row) => ({
        id: row.id,
        teacherId: asNow(row.teacherId, row),
        dayOfWeek: row.dayOfWeek,
        recurrence: row.recurrence,
        startDate: toDateStringOrNull(row.startDate),
        endDate: toDateStringOrNull(row.endDate),
      })),
      lesson.id,
      [
        { role: 'LESSON', teacherId: teacherNow },
        ...(previousNow !== teacherNow ? [{ role: 'PREVIOUS' as const, teacherId: previousNow }] : []),
      ],
    ).map((breach) => shareWarning(breach, name));
  }

  /**
   * A room the generator would not put the lesson in, as warnings (E18c, widened by g771): the lesson's room, when the edit gave it one, against what `roomAllowed` and the school's LOCK
   * rules ask of it (lay-room.ts `roomRefusalOf`, the one question every road that chooses a room asks), one sentence for the reason it fails (room-warning.ts). A hand edit that sets no
   * room, or takes it off, reads nothing; one that sets a room reads the room, the subject, the year's groups, the pupils of the lesson's classes and the school's LOCK rules, and the year
   * and the rosters it read for the judge are not read again. A transaction that writes many lessons one by one and has no batch says so (read-memo.ts) and reads each fact once. A warning
   * beside the saved lesson, never a refusal.
   */
  private async roomWarnings(
    tx: PrismaClient,
    user: AuthenticatedUser,
    lesson: { roomId: string | null; subjectId: string; studentGroupId: string; academicYearId: string; extraGroups: Array<{ studentGroupId: string }>; participants: Array<{ studentId: string }> },
    known: RoomRefusalKnown,
  ): Promise<RoomWarning[]> {
    if (lesson.roomId === null) return [];
    const brick = {
      academicYearId: lesson.academicYearId,
      studentGroupId: lesson.studentGroupId,
      subjectId: lesson.subjectId,
      roomId: lesson.roomId,
      extraGroupIds: lesson.extraGroups.map((entry) => entry.studentGroupId),
      studentIds: lesson.participants.map((entry) => entry.studentId),
    };
    // A lay has asked this room of this lesson already, and let it through (g771 L7).
    if (roomWasAllowed(tx, brick)) return [];
    const refusal = await roomRefusalOf(tx, user, brick, known);
    if (refusal === null) return [];
    // The kind's name is read only for the sentence that names it, and only when there is a sentence.
    const kind = refusal.reason === 'TYPE' && refusal.requiredRoomTypeId !== null ? await tx.roomType.findUnique({ where: { id: refusal.requiredRoomTypeId }, select: { name: true } }) : null;
    return [roomWarning(refusal, kind?.name ?? null)];
  }

  /**
   * The ämnesfördelning breaches this lesson is part of, as warnings.
   *
   * The rule is the timplanspost's — its own when it carries one, else its
   * subject's — found by the post's own key, (läsår, class, subject), which is
   * how a lesson answers a post everywhere else (the optimiser's subtraction,
   * coverage). The week it is asked of is that post's lessons as they stand
   * after the write, every one but a parked one, which occupies nothing; and
   * a lesson on the tray breaks nothing itself. Only the weeks THIS lesson
   * runs in are asked about (distributionBreaches' `about`), for the verdict
   * and for its figure, as Lärarens dag asks about the edited lessons': a
   * Monday the school had already doubled before the edit, the spring's three
   * Mondays beside an autumn-only lesson, or the even weeks' two beside an
   * odd-week one, is the subject dialog's to list, not this save's to repeat.
   *
   * ONE STATEMENT FOR A SCHOOL WITHOUT A RULE, which is every school today:
   * the post, its subject's default and the two names it would be called by
   * come back in one joined read, since the same three through Prisma's
   * relations are three statements on a write path whose statements are
   * budgeted (projected-rosters.budget.spec.ts). The week is a second
   * statement, read only when there is a rule to hold it to. Under the
   * caller's RLS like every other read here: a post the caller cannot see is
   * no post, and says nothing.
   */
  private async distributionWarnings(
    tx: PrismaClient,
    schoolId: string,
    lesson: PostLesson,
    /** The posts as postsOf read them, when the edit has; absent, they are read here. */
    read?: readonly ClassPost[],
  ): Promise<DistributionWarning[]> {
    if (lesson.isParked) return [];
    const warnings: DistributionWarning[] = [];
    for (const { studentGroupId, post } of read ?? (await this.postsOf(tx, lesson))) {
      if (post) warnings.push(...(await this.distributionWarningsOfPost(tx, schoolId, lesson, studentGroupId, post)));
    }
    return warnings;
  }

  /** The post of `studentGroupId`, the lesson's own class or one it is read with: its lessons are those of the subject that the class sits. */
  private async distributionWarningsOfPost(
    tx: PrismaClient,
    schoolId: string,
    lesson: PostLesson,
    studentGroupId: string,
    post: DistributionPost,
  ): Promise<DistributionWarning[]> {
    const rule = effectiveDistribution(post, {
      maxLessonsPerDay: post.subjectMaxLessonsPerDay,
      minDaysBetween: post.subjectMinDaysBetween,
    });
    if (!hasDistributionRule(rule)) return [];
    noteRuledWrite(tx);

    const batch = batchOf(tx);
    const week = batch
      ? await batch.postWeek(lesson.academicYearId, studentGroupId, lesson.subjectId, () => readYearLessons(tx, lesson.academicYearId))
      : await tx.masterLesson.findMany({
          where: postLessonsWhere(lesson, studentGroupId),
          select: {
            id: true,
            dayOfWeek: true,
            recurrence: true,
            startDate: true,
            endDate: true,
            // What a förläggning is compared with (week-placements.ts).
            startTime: true,
            endTime: true,
          },
        });
    const name = requirementName(post.subjectName, post.groupName);
    // A förläggning counts as the board counts it, and the lesson written from it is not counted beside it: in the week on the board and in the one the next Generera lays, where they differ.
    const weeks = await weeksWithRows(
      tx,
      { academicYearId: lesson.academicYearId, schoolId },
      week,
      (row) => row.subjectId === lesson.subjectId && row.groupIds.includes(studentGroupId),
      [lesson.id],
    );
    // Every breach asked about the lesson takes it in.
    return eachOnce(
      weeks.map((counted) =>
        distributionBreaches(
          rule,
          [
            ...counted.week.map((row) => ({
              id: row.id,
              dayOfWeek: row.dayOfWeek,
              recurrence: row.recurrence,
              startDate: toDateStringOrNull(row.startDate),
              endDate: toDateStringOrNull(row.endDate),
            })),
            ...counted.placed,
          ],
          new Set([lesson.id]),
        ),
      ),
    ).map((breach) => distributionWarning(breach, name));
  }

  /**
   * LÄRARENS DAG ON A HAND EDIT: the days and weeks of `teachers` that the
   * `edited` lessons leave over the teacher's rule, as warnings.
   *
   * The rule is the teacher's cap, a column of the work rule
   * (TeacherWorkRules), and both the day limit and the limit for teaching in
   * a row of their post for the lesson's own läsår (TeacherEmployments) — a
   * rolled year's grundschema is laid in spring, against next year's posts.
   * The week it is asked of is every lesson of that läsår the teacher is on,
   * as lead or as medlärare, as the edit leaves it, a parked one left out;
   * the arithmetic is common/teacher-day.ts (and common/stretch.ts for a
   * stretch of teaching), which the Vikarietavla counts with too and the
   * generator's checker replays. Only the weeks an edited lesson runs in are
   * asked about (teacherDayBreaches' `about`), for the verdict and for its
   * figure, as the ämnesfördelning asks about the edited lesson's weeks: a
   * Tuesday the school had already made too long, or the odd weeks' Monday
   * beside the even weeks' the edit made, is not this save's to repeat. A
   * warning and never a 409, like the ämnesfördelning: a school that gives a
   * teacher a long day by hand has decided to. And the only one there is:
   * the generator keeps the rule for every lesson it places, but takes a
   * lesson placed by hand as a fact and never refuses a week over what such
   * lessons break alone, so a breach made here is said here or nowhere. (The
   * limit for teaching in a row it only tries to keep, and only where the
   * school has turned that on in Skolregler; the warning here is not gated
   * by that switch, as the Vikarietavla's rule is not.)
   *
   * ONE WARNING PER BREACH, about the edited lesson the teacher is on: the
   * one they lead when they lead one (LEAD), else one they are medlärare on,
   * the first by name of several — a card's members are one per post, and a
   * teacher on two of them at one hour is a clash the move was refused for,
   * so several is a row the clash check let through. Two warnings that say
   * the same thing are one: only members a toast cannot tell apart anyway
   * (two posts of one class whose subjects share a name) word alike, and the
   * same sentence twice would say nothing the first did not.
   *
   * NOTHING FOR A SCHOOL WITHOUT A RULE, which is every school today: `gate`
   * comes from counts the edit's existing reads carry (teacherDayCounts), and
   * when it is shut not one statement is sent. Where it is open, the
   * teachers' work rules (the cap, one column of one row, one statement) and
   * their posts (the day limit and the limit for teaching in a row, columns
   * of one row, one statement) are one statement each, each only on its own
   * side of the gate; the week is one more, read only
   * when one of these teachers has a rule; and what an edited lesson is
   * called one more, only when a warning names a lesson the edit has not
   * read the names of (a create's, a PATCH's: their reads select no
   * relation, and two selected ones would be two statements on every edit).
   *
   * THE DAYS AND THE LIMIT FOR TEACHING IN A ROW ARE THE POST'S, which is HR
   * data: worded per reader (teacherDayWarning), and a days or a stretch
   * warning in either wording is a read of the post that told it, recorded in
   * the läslogg as one (EMPLOYMENT) for the teachers it is about. The hidden
   * wording is a read too: it says that this teacher's post holds a limit
   * this week breaks, which is the post's content. A cap is the work rule's,
   * which every member of staff reads, and records nothing.
   */
  private async teacherDayWarnings(
    tx: PrismaClient,
    user: AuthenticatedUser,
    gate: TeacherDayGate,
    academicYearId: string,
    edited: readonly TeacherDayLesson[],
    teachers: Iterable<string | null>,
  ): Promise<TeacherDayWarning[]> {
    const asked = [...new Set([...teachers].filter((teacherId): teacherId is string => teacherId !== null))];
    if (asked.length === 0) return [];
    // A Ta in reads the school's work rules that limit a day once and takes the teachers asked about out of them (the same rows the statement for these teachers would return).
    const batch = batchOf(tx);
    const workRules = gate.caps
      ? batch
        ? (await batch.once('dayRules', () => tx.teacherWorkRule.findMany({ where: { ...LIMITS_A_DAY }, select: DAY_RULE_SELECT }))).filter((row) => asked.includes(row.userId))
        : await tx.teacherWorkRule.findMany({
            where: { userId: { in: asked }, ...LIMITS_A_DAY },
            select: DAY_RULE_SELECT,
          })
      : [];
    const posts = gate.posts
      ? await tx.teacherEmployment.findMany({
          where: { academicYearId, userId: { in: asked }, ...POST_LIMITED },
          select: {
            userId: true,
            maxTeachingDaysPerWeek: true,
            maxConsecutiveTeachingMinutes: true,
            consecutiveBreakMinutes: true,
          },
        })
      : [];
    const capOf = new Map(workRules.map((row) => [row.userId, row.maxTeachingMinutesPerDay]));
    const limitsOf = new Map(posts.map((row) => [row.userId, row]));
    const rules = new Map<string, TeacherDayRule>(
      asked
        .map((teacherId): [string, TeacherDayRule] => [
          teacherId,
          {
            maxTeachingMinutesPerDay: capOf.get(teacherId) ?? null,
            maxTeachingDaysPerWeek: limitsOf.get(teacherId)?.maxTeachingDaysPerWeek ?? null,
            maxConsecutiveTeachingMinutes: limitsOf.get(teacherId)?.maxConsecutiveTeachingMinutes ?? null,
            consecutiveBreakMinutes: limitsOf.get(teacherId)?.consecutiveBreakMinutes ?? null,
          },
        ])
        .filter(([, rule]) => hasTeacherDayRule(rule)),
    );
    const times = new Map<string, TeacherTimesRule>();
    for (const row of workRules) {
      const owed = teacherTimesOf({
        lunchMinutes: row.lunchMinutes ?? null,
        lunchStart: row.lunchStartTime ? toMinutes(row.lunchStartTime) : null,
        lunchEnd: row.lunchEndTime ? toMinutes(row.lunchEndTime) : null,
        restMinutes: row.minDailyRestMinutes ?? null,
      });
      if (owed !== null) times.set(row.userId, owed);
    }
    if (rules.size === 0 && times.size === 0) return [];
    if (times.size > 0 || [...rules.values()].some(holdsTeacherDay)) noteRuledWrite(tx);

    const ruled = [...new Set([...rules.keys(), ...times.keys()])];
    const week = batch
      ? await batch.teachersWeek(academicYearId, ruled, () => readYearLessons(tx, academicYearId))
      : await tx.masterLesson.findMany({
          where: {
            academicYearId,
            isParked: false,
            OR: [{ teacherId: { in: ruled } }, { coTeacherId: { in: ruled } }],
          },
          select: {
            id: true,
            teacherId: true,
            coTeacherId: true,
            dayOfWeek: true,
            startTime: true,
            endTime: true,
            recurrence: true,
            startDate: true,
            endDate: true,
          },
        });
    const weeks = await weeksWithRows(
      tx,
      { academicYearId, schoolId: requireSchoolId(user) },
      week,
      (row) => ruled.includes(row.teacherId ?? '') || ruled.includes(row.coTeacherId ?? ''),
      edited.map((lesson) => lesson.id),
    );
    const about = new Set(edited.map((lesson) => lesson.id));
    const told: Array<{ breach: TeacherDayBreach | TeacherTimesBreach; role: TeacherDayRole; on: TeacherDayLesson[] }> = [];
    const postsTold: string[] = [];
    const theirsIn = (counted: (typeof weeks)[number], teacherId: string) => [
      ...counted.week
        .filter((row) => row.teacherId === teacherId || row.coTeacherId === teacherId)
        .map((row) => ({
          id: row.id,
          dayOfWeek: row.dayOfWeek,
          startMinutes: toMinutes(row.startTime),
          endMinutes: toMinutes(row.endTime),
          recurrence: row.recurrence,
          startDate: toDateStringOrNull(row.startDate),
          endDate: toDateStringOrNull(row.endDate),
        })),
      ...counted.placed.filter((row) => row.teacherId === teacherId || row.coTeacherId === teacherId),
    ];
    const theirs = (teacherId: string) => weeks.flatMap((counted) => theirsIn(counted, teacherId));
    const tell = (teacherId: string, breach: TeacherDayBreach | TeacherTimesBreach) => {
      const involved = edited.filter((lesson) => breach.lessonIds.includes(lesson.id));
      const led = involved.filter((lesson) => lesson.teacherId === teacherId);
      told.push(led.length > 0 ? { breach, role: 'LEAD', on: led } : { breach, role: 'CO_TEACHER', on: involved });
    };
    for (const [teacherId, rule] of rules) {
      // Every breach asked about the edited lessons takes one of them in.
      for (const breach of eachOnce(weeks.map((counted) => teacherDayBreaches(rule, theirsIn(counted, teacherId), about)))) {
        tell(teacherId, breach);
        // A breach of either of the post's two limits is read from the post.
        if (breach.kind === 'WORK_DAYS' || breach.kind === 'CONSECUTIVE') postsTold.push(teacherId);
      }
    }
    const closed = await this.closedTimesOfLunches(tx, user, academicYearId, times, theirs, about);
    for (const [teacherId, rule] of times) {
      for (const breach of eachOnce(weeks.map((counted) => teacherTimesBreaches(rule, theirsIn(counted, teacherId), closed.get(teacherId) ?? [], about)))) tell(teacherId, breach);
    }
    const unnamed = told.flatMap(({ on }) => on.filter((lesson) => lesson.requirement === undefined));
    const names = unnamed.length > 0 ? await lessonNames(tx, unnamed) : new Map<string, string>();
    const showsHr = readsHr(user);
    const warnings = new Map<string, TeacherDayWarning>();
    for (const { breach, role, on } of told) {
      const requirements = on.map((lesson) => lesson.requirement ?? names.get(lesson.id) ?? '');
      const warning = breach.kind === 'LUNCH' || breach.kind === 'REST' ? teacherTimesWarning(breach, role, requirements) : teacherDayWarning(breach, role, requirements, showsHr);
      warnings.set(JSON.stringify(warning), warning);
    }
    await recordRead(tx, 'EMPLOYMENT', postsTold, user.channel);
    return [...warnings.values()];
  }

  /**
   * When each teacher whose lunch a written lesson stands in is not there: their reservations and the other schools' holds, which take from the lunch or, over the whole window, owe
   * none. Read only where a written lesson stands in a window, so an edit outside every lunch sends what it sent.
   */
  private async closedTimesOfLunches(
    tx: PrismaClient,
    user: AuthenticatedUser,
    academicYearId: string,
    times: ReadonlyMap<string, TeacherTimesRule>,
    lessonsOf: (teacherId: string) => ReadonlyArray<{ id: string; startMinutes: number; endMinutes: number }>,
    about: ReadonlySet<string>,
  ): Promise<Map<string, ClosedTime[]>> {
    const closed = new Map<string, ClosedTime[]>();
    const asked = [...times]
      .filter(([teacherId, { lunch }]) => lunch !== null && lessonsOf(teacherId).some((lesson) => about.has(lesson.id) && lesson.startMinutes < lunch.endMinutes && lesson.endMinutes > lunch.startMinutes))
      .map(([teacherId]) => teacherId);
    if (asked.length === 0) return closed;
    const add = (teacherId: string, time: ClosedTime) => (closed.get(teacherId) ?? closed.set(teacherId, []).get(teacherId)!).push(time);
    const reserved = await tx.availabilityConstraint.findMany({
      where: { type: 'UNAVAILABLE', date: null, userId: { in: asked }, AND: [constraintsOfYear(academicYearId)] },
      select: { userId: true, dayOfWeek: true, startTime: true, endTime: true },
    });
    for (const row of reserved ?? []) {
      if (row.userId !== null && row.dayOfWeek !== null) add(row.userId, { dayOfWeek: row.dayOfWeek, startMinutes: toMinutes(row.startTime), endMinutes: toMinutes(row.endTime) });
    }
    for (const hold of (await readOtherSchoolHolds(tx, academicYearId, requireSchoolId(user))).holds) {
      if (hold.resourceKind === 'TEACHER') add(hold.resourceId, { dayOfWeek: hold.dayOfWeek, startMinutes: minutesOf(hold.startTime), endMinutes: minutesOf(hold.endTime) });
    }
    return closed;
  }

  /** Lessons the Ångra of a removal of many put back under their own ids (MassEditService.createMany): the change log and the announcement a new lesson makes. */
  async recreatedIn(tx: PrismaClient, schoolId: string, ids: readonly string[], user: AuthenticatedUser, mode: 'DIRECT' | 'DRAFT'): Promise<void> {
    const lessons = await tx.masterLesson.findMany({ where: { id: { in: [...ids] } }, select: LESSON_SELECT });
    for (const lesson of lessons) {
      await this.writeChangeLog(tx, {
        schoolId,
        academicYearId: lesson.academicYearId,
        masterLessonId: lesson.id,
        actorId: user.userId ?? null,
        action: 'CREATE',
        before: null,
        after: toResult(lesson),
      });
    }
    this.announce(tx, schoolId, mode, ids);
  }

  /**
   * Lessons handed to the engine (Lås upp omgången, E13): unlocked, and the machine's. The write itself is the caller's, set-based, under the year's lock; this is what every lesson
   * write leaves, the change log (what the flags were, and what they are now) and the announcement, once for all of them.
   */
  async handedOverIn(
    tx: PrismaClient,
    schoolId: string,
    academicYearId: string,
    lessons: ReadonlyArray<{ id: string; isLocked: boolean; isGenerated: boolean }>,
    user: AuthenticatedUser,
    mode: 'DIRECT' | 'DRAFT',
  ): Promise<void> {
    // In pieces (common/insert-pieces.ts): a whole school's locked lessons can be handed over at once.
    await insertInPieces(
      lessons.map((lesson) => ({
        schoolId,
        academicYearId,
        masterLessonId: lesson.id,
        actorId: user.userId ?? null,
        action: 'UPDATE' as const,
        before: { isLocked: lesson.isLocked, isGenerated: lesson.isGenerated },
        after: { isLocked: false, isGenerated: true },
      })),
      (data) => tx.scheduleChangeLog.createMany({ data }),
    );
    this.announce(tx, schoolId, mode, lessons.map((lesson) => lesson.id));
  }

  /**
   * The lock and the owner of the lessons of a year, put back as they were before a write of a run (F1): a move locks a lesson and takes it from the generation, and a card that
   * lands beside its block gives the block's other lessons its owner, and a run has no right to either for a lesson of the school's. `was` is what the write read before it began;
   * the lessons in `except` (those the run laid, handed over to the engine by their own write) keep what they have. One line in the change log for each lesson changed back.
   */
  async putFlagsBackIn(
    tx: PrismaClient,
    schoolId: string,
    academicYearId: string,
    was: ReadonlyMap<string, { isLocked: boolean; isGenerated: boolean }>,
    except: ReadonlySet<string>,
    user: AuthenticatedUser,
    mode: 'DIRECT' | 'DRAFT',
  ): Promise<void> {
    const rows = await tx.masterLesson.findMany({ where: { academicYearId }, select: { id: true, isLocked: true, isGenerated: true } });
    const changed = rows.filter((row) => {
      const before = was.get(row.id);
      return before !== undefined && !except.has(row.id) && (row.isLocked !== before.isLocked || row.isGenerated !== before.isGenerated);
    });
    if (changed.length === 0) return;
    for (const isLocked of [false, true]) {
      for (const isGenerated of [false, true]) {
        const ids = changed.filter((row) => was.get(row.id)!.isLocked === isLocked && was.get(row.id)!.isGenerated === isGenerated).map((row) => row.id);
        if (ids.length > 0) await tx.masterLesson.updateMany({ where: { id: { in: ids } }, data: { isLocked, isGenerated } });
      }
    }
    await tx.scheduleChangeLog.createMany({
      data: changed.map((row) => ({
        schoolId,
        academicYearId,
        masterLessonId: row.id,
        actorId: user.userId ?? null,
        action: 'UPDATE' as const,
        before: { isLocked: row.isLocked, isGenerated: row.isGenerated },
        after: { isLocked: was.get(row.id)!.isLocked, isGenerated: was.get(row.id)!.isGenerated },
      })),
    });
    this.announce(tx, schoolId, mode, changed.map((row) => row.id));
  }

  // ---------------------------------------------------------------------
  // Delete
  // ---------------------------------------------------------------------

  async remove(
    id: string,
    user: AuthenticatedUser,
    held?: PrismaClient,
  ): Promise<DeleteMasterLessonResult> {
    return this.inTransaction(user, held, async (tx) => {
      const mode = await enterGrundschemaWrite(tx, requireSchoolId(user));
      const lesson = await tx.masterLesson.findUnique({
        where: { id },
        select: { ...LESSON_SELECT, schoolId: true },
      });
      if (!lesson) {
        throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });
      }
      await lockYearForGrundschemaEdit(tx, lesson.academicYearId);
      // The lesson's own row before its calendar rows, in the order update() takes them (the year, the lesson, its rows): a delete that took the rows first and the lesson
      // after waited for an edit that held the lesson and wanted the rows, and the database ended one of them as a deadlock (g551, ~3 in 10 when both came at once).
      const held = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "MasterLessons" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`;
      if (held.length === 0) throw new NotFoundException({ message: 'Master lesson not found.', code: LESSON_NOT_FOUND });

      // Remove still-SCHEDULED materialized lessons that have not begun and
      // carry no attendance. Lessons already begun or held and lessons with
      // attendance stay (history must remain accurate); the FK sets their
      // masterLessonId to null.
      //
      // Not in DRAFT: the deletion is a draft, and its published rows stay
      // until a publish settles them. The database records which rows they
      // were (PublicationPendingRemovals, 20261011100000), in this statement's
      // own trigger, before the key is set to null.
      const { count: removedCalendarLessons } =
        mode === 'DRAFT'
          ? { count: 0 }
          : await tx.calendarLesson.deleteMany({
              where: reconcilableLessons(id),
            });

      // Direkt: the deletion took published lessons out of the calendar; asked of the school once, and the throw puts them back.
      await requireDirectReachAnswered(tx, { academicYearId: lesson.academicYearId, mode, reached: removedCalendarLessons });

      // The halves cut from this lesson (E6-2b) are halves of the lesson it was cut from now, and not of nothing: the key would clear their band (ON DELETE SET NULL), and a half that
      // nothing has published would be a new lesson for the publication, which takes the rows of its weeks from the lesson it was cut from and lays them out again (the vikarie,
      // the note and the room for a day lost, and said to be). One statement, whatever the number of halves, and none is written for a lesson nobody was cut from.
      await tx.$executeRaw`
        UPDATE "MasterLessons" h SET "splitOfId" = d."splitOfId"
          FROM "MasterLessons" d
         WHERE d."id" = ${id}::uuid AND h."splitOfId" = d."id" AND h."schoolId" = d."schoolId"
      `;
      await tx.masterLesson.delete({ where: { id } });

      await this.writeChangeLog(tx, {
        schoolId: lesson.schoolId,
        academicYearId: lesson.academicYearId,
        masterLessonId: lesson.id,
        actorId: user.userId ?? null,
        action: 'DELETE',
        before: toResult(lesson),
        after: null,
      });

      this.logger.log(
        `Master lesson deleted [lesson=${id}, removedCalendarLessons=${removedCalendarLessons}]`,
      );

      this.announce(tx, lesson.schoolId, mode, [id]);
      return { id, removedCalendarLessons };
    });
  }

  // ---------------------------------------------------------------------
  // Conflict detection
  // ---------------------------------------------------------------------

  /**
   * groupId → its pupils, from BOTH sides of the roster, and the halves in
   * play.
   *
   * A home class holds its pupils through User.studentGroupId; a teaching group
   * holds them through StudentGroupMembers. Reading only one of the two answers
   * "no shared pupils" for every pairing that matters, since the interesting
   * pair is always one of each.
   *
   * A half (class-halves.ts) answers for the pupils it MAY hold, which is a
   * question about its whole class: so a half among the groups, or a class
   * among them that has halves, brings the class and all its halves into the
   * read. One statement asks which groups those are, before the two roster
   * reads; a second only for a half whose class is not in play itself, for
   * the class's other halves.
   */
  private async rosterOf(
    tx: PrismaClient,
    basis: RosterBasis,
    groupIds: Set<string>,
    /**
     * Ersättande grupper: the subjects of the lessons in play and their
     * läsår. The groups of that läsår replacing one of them are read in the
     * same statement as the halves, and their members with every other
     * group's, so the rule asks the database nothing more
     * (common/replacing-groups.ts). Last year's SvA7, whose memberships the
     * rollover keeps as history, takes nobody off this year's svenska.
     */
    replacing: { subjectIds: readonly string[]; academicYearId: string } | null = null,
    /** An import's read-through cache (conflict-reads.ts); a hand edit passes none and reads as ever. */
    reads: ConflictReads | null = null,
  ): Promise<{
    membersOf: Map<string, Set<string>>;
    halves: GroupHalf[];
    replaced: Map<string, string>;
    /** The asked groups whose members keep their own lessons (keptByOf): teaching groups, not halves. */
    kept: Set<string>;
  }> {
    const subjectIds = replacing?.subjectIds ?? [];
    const membersOf = new Map<string, Set<string>>();
    if (groupIds.size === 0) return { membersOf, halves: [], replaced: new Map(), kept: new Set() };
    const asked = [...groupIds];
    const select = { id: true, halfOfId: true, replacesSubjectId: true, academicYearId: true, kind: true } as const;
    const read = reads
      ? await reads.groupsInPlay(tx, asked, replacing)
      : await tx.studentGroup.findMany({
          where: {
            OR: [
              { id: { in: asked } },
              { halfOfId: { in: asked } },
              ...(replacing && subjectIds.length > 0
                ? [{ replacesSubjectId: { in: [...subjectIds] }, academicYearId: replacing.academicYearId }]
                : []),
            ],
          },
          select,
        });
    const replaced = replacedSubjectOf(
      read.filter(
        (group) =>
          group.replacesSubjectId &&
          subjectIds.includes(group.replacesSubjectId) &&
          group.academicYearId === replacing?.academicYearId,
      ),
    );
    const known = new Set(read.map((group) => group.id));
    const classes = [...new Set(read.flatMap((group) => (group.halfOfId ? [group.halfOfId] : [])))];
    const unread = classes.filter((classId) => !groupIds.has(classId));
    const siblings =
      unread.length === 0
        ? []
        : reads
          ? await reads.halvesOfClasses(tx, unread)
          : await tx.studentGroup.findMany({ where: { halfOfId: { in: unread } }, select });
    const halves = [...read, ...siblings.filter((group) => !known.has(group.id))].filter(
      (group) => group.halfOfId !== null,
    );
    const ids = [...new Set([...asked, ...halves.map((half) => half.id), ...classes, ...replaced.keys()])];
    const add = (groupId: string, studentId: string) => {
      const set = membersOf.get(groupId);
      if (set) set.add(studentId);
      else membersOf.set(groupId, new Set([studentId]));
    };

    // The home side through the year's basis (projected-rosters.ts), and
    // both sides as the generator reads them (loadRosters): active STUDENTs.
    // Until Halvklasser this reader counted every pupil whose class it is,
    // a filter carried over unargued (e4e91f2c), and a leaver mostly linked
    // groups an active classmate linked anyway. A pupil who left a split
    // class unplaced cannot be placed (pupilsOfTheClass), so counted here
    // they would pair both halves with every group they were in for good:
    // a 409 on a move the board and the generator allow, and no way to
    // clear it.
    const { home: homeClass, teaching: teachingGroups } = reads
      ? await reads.pupilsOf(tx, basis, ids)
      : await Promise.all([
          readHomePupils(tx, basis, { role: 'STUDENT', isActive: true }, ids),
          tx.studentGroupMember.findMany({
            where: { studentGroupId: { in: ids }, student: { role: 'STUDENT', isActive: true } },
            select: { studentId: true, studentGroupId: true },
          }),
        ]).then(([home, teaching]) => ({ home, teaching }));
    for (const pupil of homeClass) {
      if (pupil.studentGroupId) add(pupil.studentGroupId, pupil.id);
    }
    for (const row of teachingGroups) add(row.studentGroupId, row.studentId);
    const kept = new Set(
      read.flatMap((group) => {
        const keptBy = groupIds.has(group.id) ? keptByOf(group) : undefined;
        return keptBy === undefined ? [] : [keptBy];
      }),
    );
    return { membersOf, halves, replaced, kept };
  }

  /**
   * (class, subject) → the minutes its pupils are occupied outside the lesson.
   *
   * HOW A LESSON REACHES ITS REQUIREMENT. It cannot name one: `MasterLessons`
   * has no `teachingRequirementId` column, and there is no join to invent. What
   * it does carry is the three ids the requirement is unique on —
   * `@@unique([schoolId, academicYearId, studentGroupId, subjectId])` — so
   * (year, group, subject) identifies exactly one requirement row. That is the
   * same key the regeneration path already maps demand with
   * (optimization-proxy.service.ts, preservedByDemand, which says so in as many
   * words), and it is the cheapest correct source: one indexed read of the
   * year's requirements answers for the candidate and for every lesson it might
   * meet, instead of a lookup per lesson.
   *
   * ONLY the rows that carry a number. Every school has zeroes today and most
   * always will, so the common answer is an empty map: every lookup then reads
   * NO_BUFFER, the windows below collapse to the exact half-open test the check
   * has always used, and the whole mechanism costs one query that finds nothing.
   *
   * The year's rows, not the candidate's group's: a lesson is looked up under
   * every class attending it (see `widestBufferOf`), and a guest class's
   * requirement has to be in the same map for that to mean anything.
   */
  private async pupilBuffersOf(
    tx: PrismaClient,
    academicYearId: string,
  ): Promise<Map<string, PupilBuffer>> {
    const rows = await tx.teachingRequirement.findMany({
      where: {
        academicYearId,
        OR: [{ minutesBefore: { gt: 0 } }, { minutesAfter: { gt: 0 } }],
      },
      select: {
        studentGroupId: true,
        subjectId: true,
        minutesBefore: true,
        minutesAfter: true,
      },
    });
    return new Map(
      rows.map((row) => [
        `${row.studentGroupId}:${row.subjectId}`,
        { minutesBefore: row.minutesBefore, minutesAfter: row.minutesAfter },
      ]),
    );
  }

  /**
   * The year's placed lessons of one weekday with none left out, as `findConflicts` reads them for the lesson it holds (less its own id): the klasslärare's list of waiting
   * drafts reads a day once for all of its drafts and hands it to `ConflictReads.readDayWhole`.
   */
  readWholeDay(tx: PrismaClient, academicYearId: string, dayOfWeek: number) {
    return tx.masterLesson.findMany({ where: { academicYearId, dayOfWeek, isParked: false }, select: DAY_LESSON_SELECT });
  }

  /**
   * Public since the timetable import (Schemat som tabell, schedule-exchange):
   * it holds a whole file's lessons to this one rule, one lesson at a time,
   * with the lessons already accepted from the file as `options.alongside`.
   * It only reads; the callers decide what a clash means.
   */
  async findConflicts(
    tx: PrismaClient,
    /** The year's roster basis: every pupil read below is read through it. */
    basis: RosterBasis,
    lesson: {
      /** Null when validating a brand-new lesson. */
      id: string | null;
      academicYearId: string;
      studentGroupId: string;
      /** Needed to find the requirement that carries the pupil buffer. */
      subjectId: string;
    },
    candidate: {
      dayOfWeek: number;
      startMinutes: number;
      endMinutes: number;
      teacherId: string | null;
      coTeacherId?: string | null;
      roomId: string | null;
      /** Additional classes attending (participant-aware validation). */
      extraGroupIds?: string[];
      /** Individual participating students. */
      studentIds?: string[];
      /** Which weeks the candidate runs; defaults to every week. */
      recurrence?: LessonRecurrence;
      startDate?: Date | null;
      endDate?: Date | null;
    },
    /**
     * A block card's move (moveBlockCard): the card's lessons are not where
     * they stood (`excludeIds`), and the ones moved with this candidate are
     * where they go (`alongside`), so the card is held against the rest of
     * the week and its members against each other, as one move.
     */
    options: {
      excludeIds?: readonly string[];
      alongside?: readonly DayLesson[];
      /**
       * The candidate is held against THESE lessons and not against the
       * template's lessons of its weekday: the dated lessons of one date, for
       * a klasslärare's exception (class-teacher/dated-conflicts.ts). The rule
       * is the same, every arm of it (pupils through the rosters, the buffers,
       * replacing groups, participants, the weekly unavailability); only the
       * lessons it is held against differ. A date's lesson that was cancelled
       * or moved for the date stands nowhere, though its template says it
       * does. Absent for every other caller.
       */
      against?: readonly DayLesson[];
      /**
       * An import's cache of the school's facts (conflict-reads.ts): the same
       * reads, answered once for the whole file. Absent for a hand edit.
       */
      reads?: ConflictReads;
      /**
       * The corridor between two lessons (changeover.ts): the minutes a group's lessons need after them, asked by the group of the lesson, as the engine reads the requirement's group. Asked only when
       * a lesson of the day stands within an hour of the candidate, so a day that has none asks the database nothing. Absent: none, and every answer is the one it was. The judge passes it
       * (lesson-judge.ts) and the swaps' apply: the grid's own writers.
       */
      corridor?: () => Promise<(groupId: string) => number>;
      /**
       * The year's förläggningar (common/placement-locks.ts): a row of the weekday that no lesson of it stands for is held against the candidate by the same rule as a lesson, and its hits carry the
       * row's id (`row:…`), which is no lesson's: the judge refuses a proposal of the machine's for them and tells a person's own change. Absent: the rule is the one it was.
       */
      placed?: PlacedRows;
    } = {},
  ): Promise<MasterLessonConflict[]> {
    const reads = options.reads ?? null;
    const conflicts: MasterLessonConflict[] = [];
    const candidateTeachers = [candidate.teacherId, candidate.coTeacherId ?? null]
      .filter((id): id is string => Boolean(id));
    const candidateGroups = new Set<string>([
      lesson.studentGroupId,
      ...(candidate.extraGroupIds ?? []),
    ]);
    const candidateStudents = [...new Set(candidate.studentIds ?? [])];

    // Home classes of the individual participants — a student is busy
    // whenever their own class has a lesson.
    const studentGroupOf = new Map<string, string | null>();
    if (candidateStudents.length > 0) {
      const students = await readHomeClassesOf(tx, basis, candidateStudents);
      for (const student of students) {
        studentGroupOf.set(student.id, student.studentGroupId);
      }
    }

    // The day's lessons, less the ones left out of the read: the clash rule leaves out the lesson itself and the ones named. A batch (write-batch.ts) reads the day once with none left out.
    const readDay = (leaveOut: { all: boolean }) => tx.masterLesson.findMany({
      where: {
        academicYearId: lesson.academicYearId,
        dayOfWeek: candidate.dayOfWeek,
        // A parked lesson keeps its old day and time only as a memory of where
        // it was. Reading that as a placement would refuse B the very slot A
        // was lifted out of to make room for it.
        isParked: false,
        ...(leaveOut.all
          ? {}
          : options.excludeIds?.length
            ? { id: { notIn: [...new Set([...(lesson.id ? [lesson.id] : []), ...options.excludeIds])] } }
            : lesson.id
              ? { id: { not: lesson.id } }
              : {}),
      },
      select: DAY_LESSON_SELECT,
    });
    const readSameDay = () => readDay({ all: false });
    // The year's lessons that occupy something, with the weekday: what a Ta in's batch reads once and answers every day, post and teacher from (write-batch.ts).
    const readYear = () => readYearLessons(tx, lesson.academicYearId);

    const sameDay = options.against
      ? []
      : reads
      ? await reads.dayLessons(
          lesson.academicYearId,
          candidate.dayOfWeek,
          [...new Set([...(lesson.id ? [lesson.id] : []), ...(options.excludeIds ?? [])])],
          readSameDay,
          () => readYear(),
        )
      : await readSameDay();

    const candidateWeeks = {
      recurrence: candidate.recurrence ?? 'ALL_WEEKS',
      startDate: candidate.startDate ?? null,
      endDate: candidate.endDate ?? null,
    };

    /**
     * The pupil buffers of every requirement in the year that has one.
     *
     * Read before the narrowing below, because the narrowing now depends on
     * them: a buffer can bring two lessons together that do not touch on the
     * clock, so the exact test cannot decide on its own which lessons are worth
     * asking about. Skipped when the day is empty — there is nothing to be early
     * or late for — and otherwise one query that finds nothing at the vast
     * majority of schools. See pupilBuffersOf.
     */
    const others: DayLesson[] = options.against
      ? [...options.against]
      : [
          ...sameDay,
          ...(options.alongside ?? []).filter((other) => other.id !== lesson.id),
          ...rowLessonsOf(options.placed, candidate.dayOfWeek, lesson.id, sameDay),
        ];
    // Also on an empty day when the candidate stands by the day's edge, for a writer of the grid: its own minutes may cross it (marginPastTheDay).
    const byTheEdge = options.corridor !== undefined && nearTheDaysEdge(candidate);
    const buffers =
      others.length === 0 && !byTheEdge
        ? new Map<string, PupilBuffer>()
        : reads
          ? await reads.once(`buffers|${lesson.academicYearId}`, () => this.pupilBuffersOf(tx, lesson.academicYearId))
          : await this.pupilBuffersOf(tx, lesson.academicYearId);
    /**
     * One buffer for a lesson: the WIDEST before and the WIDEST after among the
     * requirements of the classes attending it, for this subject.
     *
     * Not the primary class's. The pupils of a visiting class change and shower
     * too, and the lesson holds all of them — one omklädningsrum, one set of
     * minutes — so the only figure that covers everybody on it is the largest.
     * Erring towards blocking too long is the right direction here: the opposite
     * error puts a class in its next lesson while it is still in duschen, which
     * is not a placement anybody can rescue afterwards, while a block that is
     * ten minutes too generous only costs a slot.
     *
     * THE COST, STATED: a guest class with a longer rule lengthens the block for
     * the HOST class as well. 7A's idrott, ten minutes of ombyte, joined by 7B
     * whose row says twenty, is refused around twenty for both — 7A's own row
     * never said so. That is accepted deliberately, and it is the price of the
     * paragraph above; a school that does not want it gives the two classes the
     * same number, which is the honest reading of two classes sharing a lesson
     * anyway.
     *
     * A class with no row of its own contributes nothing rather than a zero:
     * `buffers` holds only the requirements somebody wrote a number on (see
     * pupilBuffersOf), so a guest with no rule cannot shrink the host's.
     */
    const widestBufferOf = (
      groupIds: Iterable<string>,
      subjectId: string,
    ): PupilBuffer => {
      let widest = NO_BUFFER;
      for (const groupId of groupIds) {
        const buffer = buffers.get(`${groupId}:${subjectId}`);
        if (!buffer) continue;
        widest = {
          minutesBefore: Math.max(widest.minutesBefore, buffer.minutesBefore),
          minutesAfter: Math.max(widest.minutesAfter, buffer.minutesAfter),
        };
      }
      return widest;
    };

    /** Every class ON a lesson: the one it belongs to, plus the classes joining. */
    const groupsAttending = (other: {
      studentGroupId: string;
      extraGroups: { studentGroupId: string }[];
    }): string[] => [
      other.studentGroupId,
      ...other.extraGroups.map((entry) => entry.studentGroupId),
    ];

    /** The candidate's own buffer, over its primary class and its guests alike. */
    const candidateBuffer = widestBufferOf(candidateGroups, lesson.subjectId);
    const pupilStart = candidate.startMinutes - candidateBuffer.minutesBefore;
    const pupilEnd = candidate.endMinutes + candidateBuffer.minutesAfter;

    // Narrowed before the roster is loaded below, so a day with fifty lessons
    // and one overlap still asks about one overlap. Sharing a time slot is only
    // a clash if some week holds both lessons: slöjd on odd weeks and
    // hemkunskap on even weeks may share the slot, the room and the teacher —
    // that is the point of alternating weeks.
    //
    // The widest of the tests below, deliberately: this is the PUPIL window, and
    // both lessons' buffers count. Either can be what brings the two together —
    // the candidate's own shower running into the other lesson, or the other
    // lesson's ombyte reaching back into the candidate. The teacher and the room
    // arms narrow it again inside the loop, where `shareTheClock` says why.
    //
    // The other lesson's buffer is taken over ITS attending classes, by the same
    // rule as the candidate's: the widest wins on both sides, or a guest class's
    // longer rule would hold on the lesson being placed and be forgotten on the
    // lesson it is placed against.
    // The corridor is added after each lesson, the pupils' own minutes after included (changeover.ts). Read only when something stands within the widest a school can write (the DTO's 60 minutes).
    const nearby =
      options.corridor !== undefined &&
      others.some((other) => toMinutes(other.startTime) < candidate.endMinutes + 60 && candidate.startMinutes < toMinutes(other.endTime) + 60);
    // For the day's edge only the marginal after the lesson can need the ramtider (at most the DTO's 60 minutes); ombyte and dusch are the buffers above.
    const lateEnough = byTheEdge && candidate.endMinutes + candidateBuffer.minutesAfter + 60 > DAY_END_MINUTES;
    const corridorOf = nearby || lateEnough ? await options.corridor!() : () => 0;
    const ownCorridor = corridorOf(lesson.studentGroupId);
    const sameTime = others.filter((other) => {
      if (!weeksCanOverlap(candidateWeeks, other)) return false;
      const buffer = widestBufferOf(groupsAttending(other), other.subjectId);
      return (
        toMinutes(other.startTime) - buffer.minutesBefore < pupilEnd + ownCorridor &&
        pupilStart < toMinutes(other.endTime) + buffer.minutesAfter + corridorOf(other.studentGroupId)
      );
    });
    // Two lessons that can meet ONLY in weeks no lesson is written in — a jullov between an autumn lesson to
    // the 10th of January and a spring lesson from the 4th — are no double booking: nobody sits either that
    // week, and the generator may lay them on one hour for that reason (year-periods.ts). Asked of what
    // already shares the clock, so a day with no overlap reads nothing, and of a year that has a lov only
    // (readClosedWeeks is one query for the rest).
    const closedWeeks =
      sameTime.length === 0
        ? null
        : reads
          ? await reads.once(`closedWeeks|${lesson.academicYearId}`, () => readClosedWeeks(tx, lesson.academicYearId))
          : await readClosedWeeks(tx, lesson.academicYearId);
    const heldWeeks = (window: {
      recurrence: LessonRecurrence;
      startDate: Date | null;
      endDate: Date | null;
    }) => ({
      recurrence: window.recurrence,
      startDate: window.startDate ? window.startDate.toISOString().slice(0, 10) : null,
      endDate: window.endDate ? window.endDate.toISOString().slice(0, 10) : null,
    });
    const clashing = closedWeeks
      ? sameTime.filter(
          (other) => !meetOnlyInClosedWeeks(heldWeeks(candidateWeeks), heldWeeks(other), closedWeeks, candidate.dayOfWeek),
        )
      : sameTime;

    /**
     * Which pupils each group in play holds.
     *
     * The group comparison below asks whether two groups are THE SAME. 4.1 and
     * 4ma1 are not, and they hold Alva and Bo both — so the API accepted a
     * double-booking that the web client's own engine (lib/conflicts.ts,
     * groupsShareStudents) has always refused. Every writer that is not that
     * client — the solver, an import, the mobile app, curl — went straight
     * past it.
     */
    // Empty when nothing overlaps, and rosterOf then asks the database nothing:
    // the common save lands on a day that is busy but not at this hour.
    const groupsInPlay =
      clashing.length === 0
        ? new Set<string>()
        : new Set<string>([
            ...candidateGroups,
            ...clashing.flatMap(groupsAttending),
          ]);
    const { membersOf, halves, replaced, kept } = await this.rosterOf(
      tx,
      basis,
      groupsInPlay,
      {
        subjectIds: [...new Set([lesson.subjectId, ...clashing.map((other) => other.subjectId)])],
        academicYearId: lesson.academicYearId,
      },
      reads,
    );
    // Ersättande grupper (common/replacing-groups.ts): a replacing group's
    // members are not on its subject's other lessons, so 7A's svenska and
    // SvA7's lessons share no pupil and may sit side by side. A school with
    // no replacing group finds none, and every answer below is as before.
    const replacingOf = replacingBySubject(replaced);
    /** A lesson as the rule reads it; its own group comes first in `groups`. */
    const scopeOf = (groups: Iterable<string>, subjectId: string) => {
      const groupIds = [...groups];
      const keptBy = groupIds[0] !== undefined && kept.has(groupIds[0]) ? groupIds[0] : undefined;
      return { subjectId, groupIds, ...(keptBy === undefined ? {} : { keptBy }) };
    };
    const pupilsOn = (groups: Iterable<string>, subjectId: string, named: Iterable<string>): Set<string> => {
      const scope = scopeOf(groups, subjectId);
      const pupils = new Set<string>();
      for (const groupId of scope.groupIds) for (const studentId of membersOf.get(groupId) ?? []) pupils.add(studentId);
      for (const studentId of replacedPupils(pupils, scope, new Set(named), replacingOf, membersOf)) pupils.delete(studentId);
      return pupils;
    };
    const candidatePupils = pupilsOn(candidateGroups, lesson.subjectId, candidateStudents);
    const groupsOfPupil = groupsOfPupils(membersOf);
    // With a replacing group in play, "do these share pupils" is asked of
    // each lesson's keys (pupilKeysOf: "7A without SvA7" for 7A's svenska),
    // with the relation every other reader keeps — groups that share a pupil,
    // and Halvklasser's pairs — so a hand edit is held to exactly what the
    // board paints and the generator keeps, never to a finer rule a drag
    // there would refuse.
    const sharedPairs = new Map<string, boolean>();
    const sharesGroups = (a: string, b: string): boolean => {
      const key = a < b ? `${a} ${b}` : `${b} ${a}`;
      let answer = sharedPairs.get(key);
      if (answer === undefined) {
        const of = membersOf.get(a);
        answer = halvesPair(a, b) || (of !== undefined && [...(membersOf.get(b) ?? [])].some((pupil) => of.has(pupil)));
        sharedPairs.set(key, answer);
      }
      return answer;
    };
    const keysOf = (groups: Iterable<string>, subjectId: string, named: Iterable<string>): string[] =>
      pupilKeysOf(
        scopeOf(groups, subjectId),
        replacingOf,
        sharesGroups,
        replacingGroupsOfNamed(named, (pupil) => groupsOfPupil.get(pupil) ?? [], replaced),
      );
    // Asked in the loop below, after Halvklasser's pairs exist.
    let candidateKeysOnce: string[] | null = null;
    const candidateKeys = (): string[] =>
      (candidateKeysOnce ??= keysOf(candidateGroups, lesson.subjectId, candidateStudents));
    // What a class's halves add to "these share pupils" (class-halves.ts): a
    // half and its class, and a half and every group of the class's pupils
    // still placed in no half — never the two halves of one class. The
    // engine's payload adds the same pairs, so a hand edit is held to the
    // rule the generator kept.
    const halfPairKeys = new Set(
      halfPairs(halves, membersOf, groupsOfPupils(membersOf)).map(([a, b]) => `${a}:${b}`),
    );
    const halvesPair = (a: string, b: string): boolean =>
      halfPairKeys.has(a < b ? `${a}:${b}` : `${b}:${a}`);

    /**
     * Delade salar (Placeringsregel 3, common/shared-rooms.ts): the lessons in
     * the candidate's room that the room cannot hold together with it, by id.
     * Null is a room that holds one lesson at a time, which is every room until
     * the school marks one, gives it a capacity and turns the rule on: every
     * lesson standing in it at the same time then clashes, as before.
     *
     * Asked of the candidate and ALL the lessons in the room beside it at once,
     * never pair by pair, because two classes can fit a hall that three do not.
     * Read only when a lesson is already in the room at the same hour, so a
     * save that clashes with no room asks the database nothing more.
     */
    const roomMates = candidate.roomId
      ? clashing.filter(
          (other) =>
            other.roomId === candidate.roomId &&
            toMinutes(other.startTime) < candidate.endMinutes &&
            candidate.startMinutes < toMinutes(other.endTime),
        )
      : [];
    let roomCrowded: ReadonlySet<string> | null = null;
    if (candidate.roomId && roomMates.length > 0) {
      const seats = await this.seatsOfRoom(tx, lesson.academicYearId, candidate.roomId, reads);
      if (seats !== null) {
        const pupilsOfLesson = (groups: Iterable<string>, subjectId: string, named: Iterable<string>): Set<string> =>
          new Set(lessonPupils({ ...scopeOf(groups, subjectId), named: [...named] }, membersOf, replacingOf).on);
        const crowdOf = (mates: readonly DayLesson[]): string[] =>
          [
            ...crowdedWith(
              seats,
              {
                start: candidate.startMinutes,
                end: candidate.endMinutes,
                recurrence: candidateWeeks.recurrence,
                pupils: pupilsOfLesson(candidateGroups, lesson.subjectId, candidateStudents),
              },
              mates.map((other) => ({
                start: toMinutes(other.startTime),
                end: toMinutes(other.endTime),
                recurrence: other.recurrence,
                pupils: pupilsOfLesson(
                  groupsAttending(other),
                  other.subjectId,
                  other.participants.map((entry) => entry.studentId),
                ),
              })),
            ),
          ].map((index) => mates[index]!.id);
        // The lessons are counted without the förläggningar and the förläggningar with everything, so that a row never turns a lesson's own clash on for a person's change.
        const lessonMates = roomMates.filter((other) => !isRowId(other.id));
        roomCrowded = new Set(
          lessonMates.length === roomMates.length ? crowdOf(roomMates) : [...crowdOf(lessonMates), ...crowdOf(roomMates).filter(isRowId)],
        );
      }
    }

    for (const other of clashing) {
      /**
       * The EXACT half-open test the check has always used, and the ONLY test
       * the teacher and the room arms below are allowed to see.
       *
       * THIS IS A DECISION, NOT AN OVERSIGHT. The buffer blocks the PUPILS. The
       * idrottslärare does not change or shower with the class and is free to
       * teach the slot on either side; the gymnastiksal stands empty for those
       * same minutes, because the children are in the omklädningsrummet and not
       * in it. Widening these two arms would cost an idrottslärare a third of
       * their teachable week and make a hall that is already scarce unbookable
       * for half an hour around every lesson — refusing placements that are
       * perfectly true. The solver reasons its own room arm out the same way:
       * "a room needs no time to become itself again"
       * (scheduler_solver.py:3834-3838).
       *
       * `clashing` is now the wider pupil window, so without this the two arms
       * would inherit it silently — which is exactly the refusal the decision
       * forbids.
       */
      const shareTheClock =
        toMinutes(other.startTime) < candidate.endMinutes &&
        candidate.startMinutes < toMinutes(other.endTime);

      // Hoisted above the buffer it feeds: the same set answers "do the two
      // lessons share a class" below and "whose ombyte does this lesson hold"
      // here, and they must not be allowed to disagree.
      const otherGroups = new Set<string>(groupsAttending(other));
      const otherBuffer = widestBufferOf(otherGroups, other.subjectId);
      // The corridor alone (F1): the teacher's and the room's interval is the lesson and the corridor after it; the pupils' is theirs, ombyte and dusch, and the corridor. A clash by the clock or by the
      // pupils' minutes is told as the plain rule always told it, so these are asked only when neither is.
      const otherCorridor = corridorOf(other.studentGroupId);
      // The corridor is the EARLIER lesson's own, so the minutes a refusal says are those of whichever stands first.
      const corridor = toMinutes(other.startTime) >= candidate.endMinutes ? ownCorridor : otherCorridor;
      const inCorridor =
        !shareTheClock &&
        toMinutes(other.startTime) < candidate.endMinutes + ownCorridor &&
        candidate.startMinutes < toMinutes(other.endTime) + otherCorridor;
      const pupilTimeMeets =
        toMinutes(other.startTime) - otherBuffer.minutesBefore < pupilEnd && pupilStart < toMinutes(other.endTime) + otherBuffer.minutesAfter;
      /** The pupils stand closer than the corridor and no clock or ombyte meets: whatever the rule finds below is the corridor's. */
      const corridorOnly =
        !shareTheClock &&
        !pupilTimeMeets &&
        toMinutes(other.startTime) - otherBuffer.minutesBefore < pupilEnd + ownCorridor &&
        pupilStart < toMinutes(other.endTime) + otherBuffer.minutesAfter + otherCorridor;
      const corridorHit = (kind: 'TEACHER' | 'GROUP'): MasterLessonConflict => ({
        kind,
        corridorMinutes: corridor,
        message: `${kind === 'TEACHER' ? 'Läraren' : 'Klassen eller eleverna'} behöver ${corridor} minuter mellan lektionerna, och ${other.subject.name} står för nära.`,
        masterLessonId: other.id,
      });
      /**
       * The refusal a clash the BUFFER ALONE created earns, in place of the
       * plain-overlap one.
       *
       * An admin looking at 09:00-10:00 beside 10:00-11:00, refused with "the
       * group already has Idrott och hälsa in this slot", reads it as a bug in
       * the grid: there is no overlap anywhere on their screen. Naming the
       * ombyte and the minutes it costs makes the refusal something they can act
       * on — move the lesson, or lower the number on the timplan.
       *
       * Swedish, because unlike the messages beside it this sentence exists to
       * explain a mechanism the school itself configured, and it is folded
       * straight into the 409 the admin reads.
       */
      const changing = (who: string): string =>
        `${who}: ` +
        [ombyteOf('den här lektionen', candidateBuffer), ombyteOf(other.subject.name, otherBuffer)]
          .filter((part): part is string => part !== null)
          .join(', och ') +
        '.';

      // What the pupils need between the two lessons, when their ombyte and dusch made the hit and no clock did: the earlier lesson's minutes after it and the later one's before it.
      const pupilGap =
        toMinutes(other.startTime) >= candidate.endMinutes
          ? candidateBuffer.minutesAfter + otherBuffer.minutesBefore
          : otherBuffer.minutesAfter + candidateBuffer.minutesBefore;
      const pupilMinutes = shareTheClock || pupilGap <= 0 ? {} : { pupilMinutes: pupilGap };

      const otherTeachers = [other.teacherId, other.coTeacherId].filter(Boolean);
      if (shareTheClock && candidateTeachers.some((id) => otherTeachers.includes(id))) {
        conflicts.push({
          kind: 'TEACHER',
          message: `Teacher already teaches ${other.subject.name} in this slot.`,
          masterLessonId: other.id,
        });
      } else if (inCorridor && candidateTeachers.some((id) => otherTeachers.includes(id))) {
        conflicts.push(corridorHit('TEACHER'));
      }
      if (
        shareTheClock &&
        candidate.roomId &&
        other.roomId === candidate.roomId &&
        (roomCrowded === null || roomCrowded.has(other.id))
      ) {
        conflicts.push({
          kind: 'ROOM',
          message: `Room is already booked for ${other.subject.name} in this slot.`,
          masterLessonId: other.id,
        });
      }
      // A ROOM has no corridor: the engine pads no room ("a room needs no time to become itself again", scheduler_solver.py, the fixed lessons' room arm; two lessons back to back in one room are OPTIMAL as pins).
      if ([...candidateGroups].some((groupId) => otherGroups.has(groupId))) {
        conflicts.push(
          corridorOnly
            ? corridorHit('GROUP')
            : {
                kind: 'GROUP',
                message: shareTheClock
                  ? `The group already has ${other.subject.name} in this slot.`
                  : changing('Klassen är upptagen med ombyte eller dusch i den här tiden'),
                masterLessonId: other.id,
                ...pupilMinutes,
              },
        );
      } else {
        // Different groups, same pupils: 4.1 against 4ma1. The clash is the
        // pupil's, not the group's, and it is exactly as hard. A half answers
        // for the pupils it may hold (halvesPair) — but never for the members
        // of a group replacing either lesson's subject, who are elsewhere.
        const shared =
          replaced.size === 0
            ? [...pupilsOn(otherGroups, other.subjectId, [])].some((studentId) => candidatePupils.has(studentId)) ||
              [...candidateGroups].some((groupId) => [...otherGroups].some((otherId) => halvesPair(groupId, otherId)))
            : keysOf(otherGroups, other.subjectId, other.participants.map((entry) => entry.studentId)).some((b) =>
                candidateKeys().some((a) => keysShare(a, b, sharesGroups)),
              );
        if (shared) {
          conflicts.push(
            corridorOnly
              ? corridorHit('GROUP')
              : {
                  kind: 'GROUP',
                  message: shareTheClock
                    ? `Students of this group already have ${other.subject.name} in this slot.`
                    : changing(
                        'Elever i gruppen är upptagna med ombyte eller dusch i den här tiden',
                      ),
                  masterLessonId: other.id,
                  ...pupilMinutes,
                },
          );
        }
      }

      // Individual participants: busy if their own class attends the other
      // lesson, or they participate in it individually.
      const otherStudents = new Set(
        other.participants.map((entry) => entry.studentId),
      );
      const busyStudent = candidateStudents.find((studentId) => {
        const homeGroup = studentGroupOf.get(studentId);
        return (
          otherStudents.has(studentId) ||
          (homeGroup !== null &&
            homeGroup !== undefined &&
            otherGroups.has(homeGroup) &&
            // A named pupil's class has the other lesson, unless a replacing
            // group of theirs takes them off it.
            !leavesLesson(
              replacementsOf(groupsOfPupil.get(studentId) ?? [], replaced),
              scopeOf(otherGroups, other.subjectId),
              false,
              groupsOfPupil.get(studentId) ?? [],
            ))
        );
      });
      if (busyStudent) {
        conflicts.push(
          corridorOnly
            ? corridorHit('GROUP')
            : {
                kind: 'GROUP',
                message: shareTheClock
                  ? `A participating student already has ${other.subject.name} in this slot.`
                  : changing(
                      'En deltagande elev är upptagen med ombyte eller dusch i den här tiden',
                    ),
                masterLessonId: other.id,
                ...pupilMinutes,
              },
        );
      }
      // Symmetric: students individually attending the other lesson whose
      // home class is one of the candidate's classes.
      if (other.participants.length > 0 && !busyStudent) {
        // A pupil the other lesson names whose class is this lesson's, unless
        // a replacing group of theirs takes them off this one.
        const reverse =
          replaced.size === 0
            ? await countHomePupils(
                tx,
                basis,
                { id: { in: other.participants.map((entry) => entry.studentId) } },
                [...candidateGroups],
              )
            : (await readHomeClassesOf(tx, basis, other.participants.map((entry) => entry.studentId))).filter(
                (pupil) =>
                  pupil.studentGroupId !== null &&
                  candidateGroups.has(pupil.studentGroupId) &&
                  !leavesLesson(
                    replacementsOf(groupsOfPupil.get(pupil.id) ?? [], replaced),
                    scopeOf(candidateGroups, lesson.subjectId),
                    candidateStudents.includes(pupil.id),
                    groupsOfPupil.get(pupil.id) ?? [],
                  ),
              ).length;
        if (reverse > 0) {
          conflicts.push(
            corridorOnly
              ? corridorHit('GROUP')
              : {
                  kind: 'GROUP',
                  message: shareTheClock
                    ? `A student of this class attends ${other.subject.name} in this slot.`
                    : changing(
                        'En elev i klassen är upptagen med ombyte eller dusch i den här tiden',
                      ),
                  masterLessonId: other.id,
                  ...pupilMinutes,
                },
          );
        }
      }
    }

    // Weekly (recurring) unavailability for the involved resources.
    //
    // Measured against the lesson itself, buffer and all left out, including on
    // the STUDENT_GROUP arm. A constraint is a rule about when a resource may be
    // TAUGHT, and the buffer is not teaching — widening this would refuse an
    // idrott that ends exactly where the group's afternoon stops, over twenty
    // minutes of showering that the rule was never written about. If a school
    // wants those minutes held too it can say so by moving the constraint, which
    // is a sentence it already has. Deliberately out of scope here rather than
    // forgotten.
    // An import reads the day's constraints once and picks this candidate's resources out of
    // them; a hand edit asks the database for exactly them. The same three arms, either way.
    const constraints = reads
      ? (
          await reads.once(`constraints|${lesson.academicYearId}|${candidate.dayOfWeek}`, () =>
            tx.availabilityConstraint.findMany({
              where: {
                type: 'UNAVAILABLE',
                dayOfWeek: candidate.dayOfWeek,
                date: null,
                AND: [constraintsOfYear(lesson.academicYearId)],
              },
              select: { resourceType: true, startTime: true, endTime: true, userId: true, roomId: true, studentGroupId: true },
            }),
          )
        ).filter(
          (constraint) =>
            (constraint.resourceType === 'TEACHER' && constraint.userId !== null && candidateTeachers.includes(constraint.userId)) ||
            (constraint.resourceType === 'ROOM' && candidate.roomId !== null && constraint.roomId === candidate.roomId) ||
            (constraint.resourceType === 'STUDENT_GROUP' && constraint.studentGroupId !== null && candidateGroups.has(constraint.studentGroupId)),
        )
      : await tx.availabilityConstraint.findMany({
      where: {
        type: 'UNAVAILABLE',
        dayOfWeek: candidate.dayOfWeek,
        date: null,
        OR: [
          ...candidateTeachers.map((teacherId) => ({
            resourceType: 'TEACHER' as const,
            userId: teacherId,
          })),
          ...(candidate.roomId
            ? [{ resourceType: 'ROOM' as const, roomId: candidate.roomId }]
            : []),
          {
            resourceType: 'STUDENT_GROUP' as const,
            studentGroupId: { in: [...candidateGroups] },
          },
        ],
        // An uppdrag's slot blocks only its own läsår.
        AND: [constraintsOfYear(lesson.academicYearId)],
      },
      select: { resourceType: true, startTime: true, endTime: true },
    });

    for (const constraint of constraints) {
      const overlaps =
        toMinutes(constraint.startTime) < candidate.endMinutes &&
        candidate.startMinutes < toMinutes(constraint.endTime);
      if (!overlaps) continue;

      const label =
        constraint.resourceType === 'TEACHER'
          ? 'The teacher is unavailable in this slot.'
          : constraint.resourceType === 'ROOM'
            ? 'The room is unavailable in this slot.'
            : 'The student group is unavailable in this slot.';
      conflicts.push({ kind: 'AVAILABILITY', message: label });
    }
    const past = byTheEdge ? marginPastTheDay(candidate, { before: candidateBuffer.minutesBefore, after: candidateBuffer.minutesAfter, corridor: ownCorridor }) : 0;
    if (past > 0) {
      conflicts.push({ kind: 'DAY', corridorMinutes: past, message: 'Ombyte, dusch eller marginalen går över skoldagens kant (08:00–18:00).' });
    }

    return conflicts;
  }

  /**
   * The seats a room can be shared under, or null when it is exclusive
   * (common/shared-rooms.ts): the school's Skolregler hold the rule off (the
   * default), the room is not marked shareable, or it has no capacity. An
   * import answers both reads once for the whole file (`reads`).
   */
  private async seatsOfRoom(
    tx: PrismaClient,
    academicYearId: string,
    roomId: string,
    reads: ConflictReads | null,
  ): Promise<number | null> {
    const mode = reads
      ? await reads.once(`sharedMode|${academicYearId}`, () => readSharedMode(tx, { academicYearId }))
      : await readSharedMode(tx, { academicYearId });
    if (mode === 'OFF') return null;
    const seats = reads
      ? await reads.once(`sharedSeats|${academicYearId}|${roomId}`, () => readSharedSeats(tx, mode, [roomId]))
      : await readSharedSeats(tx, mode, [roomId]);
    return seats.get(roomId) ?? null;
  }

  /**
   * The staff room hears of a DIRECT change, exactly as before; a DRAFT
   * change is a draft, and only the school's admins hear of it.
   *
   * Said when the transaction has COMMITTED (PrismaService.onCommit), and not in it: a collaborator who read the year at once
   * could read it before the commit and find the lessons as they were. That was a stale read that the next read mended; now that
   * the event says which lessons changed, and the client reads just those (use-timetable-realtime.ts), it would be a stale
   * lesson that nothing mends. A write that fails or is retried is not announced for the run that did not commit. Outside a
   * transaction there is no commit to wait for, and it is said at once.
   *
   * ONE TRANSACTION, ONE TELLING. A transaction that writes many lessons through createIn / updateIn (Lägg det som går's Ta in is the one that does)
   * said a thing for each, and every open timetable answered each with a read of its own and a refresh of its lists: 130 lessons taken in were 130
   * events. The ids of the transaction are collected and told together, once it has committed, as the bulk paths below already name theirs; over the
   * gateway's cap of lessons the event names none and a client reads the year (MASTER_TIMETABLE_IDS_MAX).
   */
  private announce(tx: PrismaClient, schoolId: string, mode: 'DIRECT' | 'DRAFT', lessonIds: readonly string[]): void {
    const say = (school: string, how: 'DIRECT' | 'DRAFT', ids: readonly string[]) =>
      this.realtime.notifyMasterTimetableChanged(school, how === 'DRAFT' ? { draft: true, lessonIds: ids } : { lessonIds: ids });
    const held = this.prisma.commitLocal(tx, ANNOUNCED, () => ({ hooked: false, told: new Map<string, { schoolId: string; mode: 'DIRECT' | 'DRAFT'; ids: Set<string> }>() }));
    // Outside a transaction there is no commit to wait for.
    if (!held) return say(schoolId, mode, lessonIds);
    const key = `${schoolId}|${mode}`;
    const entry = held.told.get(key) ?? { schoolId, mode, ids: new Set<string>() };
    held.told.set(key, entry);
    for (const id of lessonIds) entry.ids.add(id);
    if (held.hooked) return;
    held.hooked = this.prisma.onCommit(tx, async () => {
      for (const told of held.told.values()) say(told.schoolId, told.mode, [...told.ids]);
    });
  }

  // ---------------------------------------------------------------------
  // Audit trail
  // ---------------------------------------------------------------------

  private async writeChangeLog(
    tx: PrismaClient,
    entry: {
      schoolId: string;
      academicYearId: string;
      masterLessonId: string | null;
      actorId: string | null;
      action: 'CREATE' | 'UPDATE' | 'DELETE' | 'REGENERATE';
      before: MasterLessonResult | null;
      after: MasterLessonResult | null;
    },
  ): Promise<void> {
    await tx.scheduleChangeLog.create({
      data: {
        schoolId: entry.schoolId,
        academicYearId: entry.academicYearId,
        masterLessonId: entry.masterLessonId,
        actorId: entry.actorId,
        action: entry.action,
        before: (entry.before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: (entry.after ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  }
}

// ---------------------------------------------------------------------------

/** The problem `code` of an edit that would move or change a förlagd lesson (Förlagda poster). */
export const LESSON_IS_PLACED = 'LESSON_IS_PLACED';
/** An exemption rests on the lock: a request that grants one and takes the lock off in the same breath contradicts itself. */
const EXEMPTION_NEEDS_LOCK = 'exempt: an exemption is a locked lesson; isLocked cannot be false in the same request.';
/** A lesson on the tray occupies nothing, so it stands against no rule and is given no exemption (granskaren g467, L-3). */
const EXEMPTION_NOT_FOR_TRAY = 'exempt: a lesson on the tray is given no exemption; put it back first.';
/** A lesson Generera wrote from a förläggning stands as the post says, and no exemption is given it here. */
const EXEMPTION_NOT_FOR_PLACED = 'exempt: a lesson Generera wrote from a förläggning is given no exemption; change the förläggning.';

/** The breaches of several weeks, each day's (or pair of days') of a kind once: as the first week that has it says it. */
function eachOnce<Breach extends { kind: string; dayOfWeek?: number; firstDay?: number; secondDay?: number }>(weeks: ReadonlyArray<readonly Breach[]>): Breach[] {
  const told = new Set<string>();
  return weeks.flatMap((breaches) => {
    const keyOf = (breach: Breach) => `${breach.kind}|${breach.dayOfWeek ?? breach.firstDay ?? ''}|${breach.secondDay ?? ''}`;
    const fresh = breaches.filter((breach) => !told.has(keyOf(breach)));
    for (const breach of fresh) told.add(keyOf(breach));
    return fresh;
  });
}

/**
 * A lesson Generera wrote from a förläggning that nothing else keeps (preserved-lessons.ts): the engine is sent the row and never this lesson (placement-locks.ts), so where it stands, a put back
 * from the tray included, is no lock and the class's break is not asked of it (judgeLessons, `loose`); the row is read as the lock it is.
 */
function onlyItsRowKeepsIt(lesson: { fromPlacement: boolean; isGenerated: boolean; extraGroups: readonly unknown[]; participants: readonly unknown[] }): boolean {
  return lesson.fromPlacement && lesson.isGenerated && lesson.extraGroups.length === 0 && lesson.participants.length === 0;
}

/**
 * FÖRLAGDA POSTER: a lesson Generera wrote from a förläggning on its
 * timplanspost (fromPlacement) is the förläggning's in the grundschema, and
 * the next Generera writes it again from the förläggning. Moved, given another
 * room, teacher, weeks, class or pupils by hand, it would either be put back
 * without a word, or — once the edit handed it to the school (a window, a
 * second class, named pupils) — be kept beside its förläggning, and every
 * Generera of the school would then be refused for a clash with itself
 * (review of #293, MEDEL-2). So the edit is refused, saying where the lesson
 * is changed. Locking, unlocking and parking it change nothing of that, and
 * a save that restates what the lesson already is (the dialog sends every
 * field) is no change.
 */
function assertPlacedLessonStands(
  lesson: {
    dayOfWeek: number;
    startTime: Date;
    endTime: Date;
    roomId: string | null;
    teacherId: string | null;
    coTeacherId: string | null;
    recurrence: LessonRecurrence;
    startDate: Date | null;
    endDate: Date | null;
    studentGroupId: string;
    extraGroups: { studentGroupId: string }[];
    participants: { studentId: string }[];
  },
  candidate: {
    dayOfWeek: number;
    startMinutes: number;
    endMinutes: number;
    roomId: string | null;
    teacherId: string | null;
    coTeacherId: string | null;
    recurrence: LessonRecurrence;
    startDate: Date | null;
    endDate: Date | null;
    extraGroupIds: string[];
    studentIds: string[];
  },
): void {
  const day = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);
  const sameSet = (a: readonly string[], b: readonly string[]) =>
    new Set(a).size === new Set(b).size && a.every((id) => b.includes(id));
  const stands =
    candidate.dayOfWeek === lesson.dayOfWeek &&
    candidate.startMinutes === toMinutes(lesson.startTime) &&
    candidate.endMinutes === toMinutes(lesson.endTime) &&
    candidate.roomId === lesson.roomId &&
    candidate.teacherId === lesson.teacherId &&
    candidate.coTeacherId === lesson.coTeacherId &&
    candidate.recurrence === lesson.recurrence &&
    day(candidate.startDate) === day(lesson.startDate) &&
    day(candidate.endDate) === day(lesson.endDate) &&
    sameSet(candidate.extraGroupIds, lesson.extraGroups.map((entry) => entry.studentGroupId).filter((id) => id !== lesson.studentGroupId)) &&
    sameSet(candidate.studentIds, lesson.participants.map((entry) => entry.studentId));
  if (!stands) throw lessonIsPlaced();
}

/** The 409 for an edit that would move or change a förlagd lesson: a post's own or a block's. */
export function lessonIsPlaced(): ConflictException {
  return new ConflictException({
    message:
      'Lektionen är förlagd på timplanen och skrivs om därifrån vid varje Generera. Ändra förläggningen på timplansposten, eller för ett parallellt block på blocket, i stället.',
    code: LESSON_IS_PLACED,
  });
}

/** The lessons of a post: those of its subject that its class sits, its own and another class's read with it (lesson-posts.ts), the parked ones left out. */
function postLessonsWhere(lesson: { academicYearId: string; subjectId: string }, studentGroupId: string): Prisma.MasterLessonWhereInput {
  return { academicYearId: lesson.academicYearId, subjectId: lesson.subjectId, isParked: false, OR: [{ studentGroupId }, { extraGroups: { some: { studentGroupId } } }] };
}

/** The year's lessons that occupy something, as the clash rule reads a day's (DayLesson) and with the weekday: one statement, for a Ta in's batch (write-batch.ts). */
export function readYearLessons(tx: PrismaClient, academicYearId: string): Promise<StoredLesson[]> {
  return tx.masterLesson.findMany({
    where: { academicYearId, isParked: false },
    select: {
      id: true,
      teacherId: true,
      coTeacherId: true,
      roomId: true,
      studentGroupId: true,
      subjectId: true,
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      recurrence: true,
      startDate: true,
      endDate: true,
      fromPlacement: true,
      isGenerated: true,
      subject: { select: { name: true } },
      extraGroups: { select: { studentGroupId: true } },
      participants: { select: { studentId: true } },
    },
  });
}

/**
 * A lesson the Ta in has written, as the clash rule reads the day's lessons (DayLesson): the row it was written as, and the subject's name beside it, which the batch reads once
 * for each subject and not once for each lesson.
 */
async function dayLessonOf(
  tx: PrismaClient,
  batch: WriteBatch,
  lesson: {
    id: string;
    teacherId: string | null;
    coTeacherId: string | null;
    roomId: string | null;
    studentGroupId: string;
    subjectId: string;
    dayOfWeek: number;
    startTime: Date;
    endTime: Date;
    recurrence: LessonRecurrence;
    startDate: Date | null;
    endDate: Date | null;
    fromPlacement?: boolean;
    isGenerated?: boolean;
    extraGroups: Array<{ studentGroupId: string }>;
    participants: Array<{ studentId: string }>;
  },
): Promise<StoredLesson> {
  const subject = await batch.once(`subjectName|${lesson.subjectId}`, () => tx.subject.findUnique({ where: { id: lesson.subjectId }, select: { name: true } }));
  return {
    id: lesson.id,
    teacherId: lesson.teacherId,
    coTeacherId: lesson.coTeacherId,
    roomId: lesson.roomId,
    studentGroupId: lesson.studentGroupId,
    subjectId: lesson.subjectId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: lesson.startTime,
    endTime: lesson.endTime,
    recurrence: lesson.recurrence,
    startDate: lesson.startDate,
    endDate: lesson.endDate,
    fromPlacement: lesson.fromPlacement ?? false,
    isGenerated: lesson.isGenerated ?? false,
    subject: { name: subject?.name ?? '' },
    extraGroups: lesson.extraGroups.map((entry) => ({ studentGroupId: entry.studentGroupId })),
    participants: lesson.participants.map((entry) => ({ studentId: entry.studentId })),
  };
}

export const LESSON_SELECT = {
  id: true,
  academicYearId: true,
  subjectId: true,
  studentGroupId: true,
  teacherId: true,
  coTeacherId: true,
  roomId: true,
  dayOfWeek: true,
  startTime: true,
  endTime: true,
  isLocked: true,
  isParked: true,
  exemptFrom: true,
  recurrence: true,
  startDate: true,
  endDate: true,
  extraGroups: { select: { studentGroupId: true } },
  participants: { select: { studentId: true } },
} as const;

/** A work rule that holds a cap (Lärarens dag, 20261123090000). */
/** A work rule that limits a teacher's day: a cap on its teaching (Lärarens dag), a lunch it owes, or a rest to the next (common/teacher-times.ts). */
const LIMITS_A_DAY = {
  OR: [{ maxTeachingMinutesPerDay: { not: null } }, { lunchMinutes: { not: null } }, { minDailyRestMinutes: { not: null } }],
};
const DAY_RULE_SELECT = { userId: true, maxTeachingMinutesPerDay: true, lunchMinutes: true, lunchStartTime: true, lunchEndTime: true, minDailyRestMinutes: true } as const;
/**
 * A post that holds a limit of either kind: a day limit (Lärarens dag,
 * 20261123090000) or a limit for teaching in a row (Sammanhängande
 * undervisning, 20261218090000), both HR data of the post. One filter on the
 * one table, so the gate and the read it opens stay the statements they were.
 */
const POST_LIMITED = {
  OR: [{ maxTeachingDaysPerWeek: { not: null } }, { maxConsecutiveTeachingMinutes: { not: null } }],
};

/**
 * LÄRARENS DAG'S GATE, COUNTED INSIDE THE SCHOOL'S STATEMENT: whether any
 * teacher of the school has a cap (CAPPED), and whether any post of the
 * edited lesson's year has a day limit or a limit for teaching in a row
 * (POST_LIMITED) — the year found as the one holding the lesson, since the
 * lesson is not read yet when the statement is built.
 *
 * update() and moveBlockCard() already read the lesson's school (its clock,
 * and whether R1 or R2 settles its year), so a `_count` there is a join in a
 * statement that is sent anyway, where a read of the rules would be one more
 * on every drag of every school (projected-rosters.budget.spec.ts, and the
 * adapter probe's case (z), which counts it at Postgres). A school without a
 * rule — every school until an administrator sets one — then pays nothing:
 * the counts are 0, and teacherDayWarnings sends no statement. Coarse on
 * purpose: a school with one capped teacher reads the edited lesson's
 * teachers' caps on every edit that changes a teacher's day, one indexed
 * statement, rather than carrying the teachers' ids into a filter the
 * lesson's own read has not answered yet.
 */
function teacherDayCounts(lessonId: string) {
  return {
    teacherWorkRules: { where: LIMITS_A_DAY },
    teacherEmployments: {
      where: { ...POST_LIMITED, academicYear: { is: { masterLessons: { some: { id: lessonId } } } } },
    },
  };
}

/**
 * Whether the edited lesson's year has any förläggning (L2e), counted inside the school's statement as teacherDayCounts is: with none, the clash rule reads no rows and sends no statement
 * more. The year is the one holding the lesson, since the lesson is not read yet when the statement is built.
 */
function placementCounts(lessonId: string) {
  const ofTheYear = { is: { masterLessons: { some: { id: lessonId } } } };
  return {
    requirementPlacements: { where: { requirement: { academicYear: ofTheYear } } },
    blockPlacements: { where: { block: { academicYear: ofTheYear } } },
  };
}

/** The clash rule's rows for a judge (lesson-judge.ts JudgeWorld.placed), read once for the transaction; nothing when the counts say the year has none. */
function placedOfYear(
  tx: PrismaClient,
  counted: number,
  academicYearId: string,
  schoolId: string,
): { placed?: () => Promise<PlacedRows> } {
  return counted > 0 ? { placed: () => readRowsOfYear(tx, { academicYearId, schoolId }, readsOfTransaction(tx)) } : {};
}

/** The two counts of placementCounts, summed; 0 for a read that carries none (a mocked school). */
const placedCounted = (count: { requirementPlacements?: number; blockPlacements?: number }): number => (count.requirementPlacements ?? 0) + (count.blockPlacements ?? 0);

function teacherDayGateOf(count: { teacherWorkRules: number; teacherEmployments: number }): TeacherDayGate {
  return { caps: count.teacherWorkRules > 0, posts: count.teacherEmployments > 0 };
}

/**
 * What the lessons are called, by id (requirementName, as the ämnesfördelning's
 * warning calls a lesson): the subject and the class joined in ONE statement,
 * where the same two as selected relations of a lesson read would be two
 * more. Under the caller's RLS, which shows an editor the lesson they just
 * wrote and its names; a lesson it did not show would go unnamed ('').
 */
async function lessonNames(tx: PrismaClient, lessons: readonly TeacherDayLesson[]): Promise<Map<string, string>> {
  const ids = [...new Set(lessons.map((lesson) => lesson.id))];
  const rows = await tx.$queryRaw<Array<{ id: string; subjectName: string; groupName: string }>>`
    SELECT m."id", s."name" AS "subjectName", g."name" AS "groupName"
      FROM "MasterLessons" m
      JOIN "Subjects" s ON s."id" = m."subjectId"
      JOIN "StudentGroups" g ON g."id" = m."studentGroupId"
     WHERE m."id" = ANY(${ids}::uuid[])`;
  return new Map(rows.map((row) => [row.id, requirementName(row.subjectName, row.groupName)]));
}

/**
 * A breach as the warning a hand edit gets back, worded for its reader: the
 * cap's figures to anybody, the post's (the days' and the stretch's) to a
 * reader with HR-läs only (see TeacherDayWarning). About the edited lessons
 * the teacher is on in `role`, by name, and named by the first of them as
 * Swedish sorts names: one lesson in a toast, the same one whatever order
 * they were read in.
 */
/** The warning of a lunch or a night (common/teacher-times.ts): the work rule's, so worded alike for every reader. */
export function teacherTimesWarning(breach: TeacherTimesBreach, role: TeacherDayRole, requirements: readonly string[]): TeacherDayWarning {
  const [requirement] = [...requirements].sort((a, b) => a.localeCompare(b, 'sv'));
  return breach.kind === 'LUNCH'
    ? { code: 'TEACHER_LUNCH_TAKEN', params: { role, requirement, day: breach.dayOfWeek, minutes: breach.minutes } }
    : { code: 'TEACHER_REST_TOO_SHORT', params: { role, requirement, day: breach.firstDay, minutes: breach.min } };
}

export function teacherDayWarning(
  breach: TeacherDayBreach,
  role: TeacherDayRole,
  requirements: readonly string[],
  showsHr: boolean,
): TeacherDayWarning {
  const [requirement] = [...requirements].sort((a, b) => a.localeCompare(b, 'sv'));
  if (breach.kind === 'DAILY_CAP') {
    return {
      code: 'TEACHER_DAY_TOO_LONG',
      params: { role, requirement, day: breach.dayOfWeek, minutes: breach.minutes, cap: breach.cap },
    };
  }
  if (breach.kind === 'CONSECUTIVE') {
    return showsHr
      ? {
          code: 'TEACHER_CONSECUTIVE_TOO_LONG',
          params: {
            role,
            requirement,
            day: breach.dayOfWeek,
            minutes: breach.minutes,
            max: breach.max,
            breakMinutes: breach.breakMinutes,
          },
        }
      : { code: 'TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN', params: { role, requirement } };
  }
  return showsHr
    ? { code: 'TEACHER_WEEK_TOO_MANY_DAYS', params: { role, requirement, days: breach.days, max: breach.max } }
    : { code: 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN', params: { role, requirement } };
}

export interface LessonRecord {
  id: string;
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  isLocked: boolean;
  isParked: boolean;
  /** Optional for a record built by hand (a fake); the row always has it. */
  exemptFrom?: readonly string[];
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  extraGroups: Array<{ studentGroupId: string }>;
  participants: Array<{ studentId: string }>;
}

/** A lesson on updateIn's `told`: as it is after the edit, and who held it before. */
export type ToldResult = MasterLessonResult & { taughtBefore?: ReadonlyArray<string | null> };

export function toResult(lesson: LessonRecord): MasterLessonResult {
  return {
    id: lesson.id,
    academicYearId: lesson.academicYearId,
    subjectId: lesson.subjectId,
    studentGroupId: lesson.studentGroupId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: toHHMM(lesson.startTime),
    endTime: toHHMM(lesson.endTime),
    roomId: lesson.roomId,
    teacherId: lesson.teacherId,
    coTeacherId: lesson.coTeacherId,
    isLocked: lesson.isLocked,
    isParked: lesson.isParked,
    recurrence: lesson.recurrence,
    // Dates go out as YYYY-MM-DD: the column is a DATE, and an ISO timestamp
    // would invite a timezone shift on the way back in.
    startDate: toDateStringOrNull(lesson.startDate),
    endDate: toDateStringOrNull(lesson.endDate),
    extraGroupIds: lesson.extraGroups.map((entry) => entry.studentGroupId),
    studentIds: lesson.participants.map((entry) => entry.studentId),
    // Only a lesson with an exemption says so: every other lesson is the object it was before the column (versions, the change log, a diff).
    ...(exemptionsOf(lesson.exemptFrom).length > 0 ? { exemptFrom: exemptionsOf(lesson.exemptFrom) } : {}),
  };
}

function toDateStringOrNull(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

const DAY_FORM = /^\d{4}-\d{2}-\d{2}(?:T|$)/;

/**
 * `YYYY-MM-DD` (or null/undefined) to the midnight-UTC date a DATE column holds. A time of day after the date is let go, as it always was
 * (the first ten characters are the day). What is no `YYYY-MM-DD` at the front is a 400 LESSON_DATE_FORM, and not the 500 it was: the
 * validator the DTOs use takes the ISO 8601 forms `20260817`, `2026-W34-1` and `2026-229` as dates, and slicing ten characters of those
 * built a date that is not one, which threw where the lesson was told back (granskaren g511, L-6).
 */
/** A lesson whose first date is after its last runs no week, and a publication in Utkast cannot write it (the published row is held to the order by the database). */
function assertDatesInOrder(startDate: Date | null, endDate: Date | null): void {
  if (startDate && endDate && endDate < startDate) {
    throw new BadRequestException({ message: 'endDate must not be before startDate.', code: DATE_RANGE_ORDER });
  }
}

function parseDateOrNull(value: string | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const day = DAY_FORM.test(value) ? new Date(`${value.slice(0, 10)}T00:00:00.000Z`) : null;
  if (day === null || Number.isNaN(day.getTime())) {
    throw new BadRequestException({ message: 'startDate and endDate must be told as YYYY-MM-DD.', code: LESSON_DATE_FORM });
  }
  return day;
}

/** The same ids, whatever the order. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');
}

/** Two lists of ids as sets: the order and the doubles of a list say nothing. */
function sameSetOf(a: readonly string[], b: readonly string[]): boolean {
  return new Set(a).size === new Set(b).size && a.every((id) => b.includes(id));
}

function toMinutes(time: Date): number {
  return time.getUTCHours() * 60 + time.getUTCMinutes();
}

/**
 * One lesson's buffer as half a sentence: "Idrott och hälsa kräver 10 min ombyte
 * före och 20 min dusch och ombyte efter".
 *
 * Null when the lesson has no buffer at all, so the refusal names only the
 * lesson that actually costs the minutes. A clash is never explained by two
 * empty buffers — if both were empty the two lessons would overlap outright and
 * get the plain message instead.
 */
function ombyteOf(label: string, buffer: PupilBuffer): string | null {
  const sides: string[] = [];
  if (buffer.minutesBefore > 0) {
    sides.push(`${buffer.minutesBefore} min ombyte före`);
  }
  if (buffer.minutesAfter > 0) {
    sides.push(`${buffer.minutesAfter} min dusch och ombyte efter`);
  }
  return sides.length === 0 ? null : `${label} kräver ${sides.join(' och ')}`;
}

/** The ids do not name one block's card, one lesson per post of the block. */
export function notABlockCard(): BadRequestException {
  return new BadRequestException({
    message: 'lessonIds: lektionerna är inte ett parallellt blocks lektioner i samma tid, en per post i blocket.',
    code: NOT_A_BLOCK_CARD,
  });
}

/** A card read in one slot that no longer stands in it. */
export function blockCardStale(): ConflictException {
  return new ConflictException({
    message: 'Blockets lektioner står inte längre tillsammans i den tiden. Ladda om schemat och försök igen.',
    code: BLOCK_CARD_STALE,
  });
}

/** Minutes after midnight as the HH:MM a card compares (block-lessons.ts). */
function clockOf(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function toHHMM(time: Date): string {
  const h = time.getUTCHours().toString().padStart(2, '0');
  const m = time.getUTCMinutes().toString().padStart(2, '0');
  return `${h}:${m}`;
}

/** Re-exported: the rule lives with the one move rule it belongs to. */
export { reconcilableLessons };
