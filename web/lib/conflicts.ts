// Client-side conflict engine for the master timetable.
//
// Mirrors the server-side validation in `src/calendar/master-lessons.service.ts`
// (teacher/room/group double-bookings + weekly UNAVAILABLE constraints) so the
// UI can highlight existing clashes on the grid and give red/green feedback
// *during* a drag, before anything is saved. The server remains the source of
// truth — every mutation is still validated there.

import type {
  AvailabilityConstraint,
  LessonRecurrence,
  MasterLesson,
} from "@/lib/types";
import { meetOnlyInClosedWeeks, type ClosedWeeks } from "@/lib/closed-weeks";
import { breaksFrame, corridorOf, EVERY_YEAR, type FrameTime } from "@/lib/frame-times";
import { spanMeetsRule, type GradeSpan } from "@/lib/grade-span";
import { mealMeetsWindow, type MealWindow } from "@/lib/lunch-window";
import { timeToMinutes } from "@/lib/utils";
import {
  keptByOf,
  keysShare,
  leavesLesson,
  pupilKeysOf,
  replacedSubjectOf,
  replacementsOf,
  replacingBySubject,
  replacingGroupsOfNamed,
  yearsOf,
} from "@/lib/replacing-groups";

/**
 * A class's meal on a weekday: the minutes it holds and, when it holds only
 * some weeks of the läsår, which (src/common/lunch-window.ts).
 */
export interface Meal extends MealWindow {
  startMinutes: number;
  endMinutes: number;
}

/**
 * The meals of each group by `groupId:weekday`. One meal, or several when the
 * class eats at another time in another part of the year: a lesson is held to
 * those of its own weeks.
 */
export type LunchOf = Map<string, Meal | readonly Meal[]>;

/**
 * FRAME is its own kind rather than a second AVAILABILITY.
 *
 * The two are answered differently by the person reading them. "Läraren är
 * upptagen" is about one row and is fixed by moving one lesson; "åk 4 slutar
 * 15:00" is about the shape of the school day, and the fix may be the frame
 * rather than the lesson. Folding them together would make the grid say the
 * same sentence for both.
 */
export type ConflictKind =
  | "TEACHER"
  | "ROOM"
  | "GROUP"
  | "AVAILABILITY"
  | "FRAME"
  | "LUNCH"
  | "ROOM_LOCK"
  /**
   * VÄXLINGSTIDEN: two lessons that do not touch and stand closer than the ramtid's `changeoverMinutes`. A clash of the shape of the
   * school day like FRAME, and the gateway's own reason (CHANGEOVER), with no exemption: the time is refused.
   */
  | "CHANGEOVER";

export interface ConflictHit {
  kind: ConflictKind;
  /** The other master lesson involved, when applicable. */
  otherLessonId?: string;
  /**
   * GROUP only: the two lessons do not overlap on the clock at all, and the
   * clash exists solely because the PUPILS need time on one side or the other —
   * ombyte before idrotten, dusch after it.
   *
   * A flag rather than a sentence, because lib/ holds no user-facing text: the
   * page turns it into the Swedish the API's own 409 uses. It is here because
   * the kind alone misleads in exactly this case — "the group is busy" over a
   * slot an admin can see is empty reads as a bug in the grid, not as a rule
   * the school itself configured.
   *
   * NOT a ConflictKind of its own, deliberately. The API reports this as a
   * GROUP conflict with a different message (master-lessons.service.ts,
   * findConflicts), and this file exists to mirror its verdicts — a kind the
   * server never sends would be a second vocabulary for one rule.
   */
  pupilBufferOnly?: true;
  /** With pupilBufferOnly: the minutes the pupils need between the two lessons, the earlier one's after it and the later one's before it, as the gateway's `pupilMinutes` says them (g462 L-7, g711 L3). */
  pupilMinutes?: number;
  /** CHANGEOVER only: whose minutes they are and how many, the gateway's `params.resource` and `params.minutes`. DAY: the lesson's own margins cross the day's edge, and no other lesson is named. */
  resource?: "TEACHER" | "ROOM" | "GROUP" | "DAY";
  minutes?: number;
}

/**
 * Minutes the PUPILS of a lesson are occupied outside it: ombyte before
 * idrotten, dusch and ombyte after it.
 *
 * The browser mirror of the API's own PupilBuffer. Written on the
 * TeachingRequirement, so it is said once per (class, subject) and read here
 * per lesson — see buildPupilBufferMap for how a lesson reaches its row.
 */
export interface PupilBuffer {
  minutesBefore: number;
  minutesAfter: number;
}

/** Minute-based view of a lesson placement used for validation. */
export interface Placement {
  id: string | null;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  teacherId: string | null;
  coTeacherId?: string | null;
  roomId: string | null;
  studentGroupId: string;
  /**
   * The lesson's subject. Ersättande grupper (lib/replacing-groups.ts): a
   * replacing group's members are on none of its subject's other lessons.
   * Absent, the lesson answers for all of its groups' pupils, as before.
   */
  subjectId?: string;
  /** Additional classes attending. */
  extraGroupIds?: string[];
  /** Individual participating students. */
  studentIds?: string[];
  /** Which weeks the lesson runs; absent means every week. */
  recurrence?: LessonRecurrence;
  startDate?: string | null;
  endDate?: string | null;
  /**
   * The pupils' own minutes on either side of this lesson. Absent — the file's
   * convention for an optional argument — means none are checked, which is the
   * honest reading of a caller that has not loaded the timplan: every school
   * carries 0 here today and most always will, and with both absent every test
   * below collapses to the exact half-open one the check has always used.
   */
  minutesBefore?: number;
  minutesAfter?: number;
}

/**
 * Whether two placements can ever fall in the same week.
 *
 * The browser mirror of the API's weeksCanOverlap: a lesson on odd weeks and
 * one on even weeks may share a slot, a room and a teacher. The two must agree
 * — if the grid says a slot is free and the API disagrees, the drag is
 * rejected after the fact; if the grid is the lenient one, the school is shown
 * a schedule the API will never accept.
 */
export function weeksCanOverlap(a: Placement, b: Placement): boolean {
  const first = a.recurrence ?? "ALL_WEEKS";
  const second = b.recurrence ?? "ALL_WEEKS";
  if (
    (first === "ODD_WEEKS" && second === "EVEN_WEEKS") ||
    (first === "EVEN_WEEKS" && second === "ODD_WEEKS")
  ) {
    return false;
  }

  // Dates are YYYY-MM-DD, so a string comparison is a date comparison.
  if (a.endDate && b.startDate && a.endDate < b.startDate) return false;
  if (b.endDate && a.startDate && b.endDate < a.startDate) return false;

  return true;
}

/**
 * Every class in the room, not just the one the placement is named for.
 *
 * Exported because gaps.ts has to ask the same question of its probes, and a
 * multi-group probe is not an edge case there — buildProbes folds a search over
 * several classes into ONE placement carrying the rest in extraGroupIds. A
 * second copy of this line in that file read only the first of them, and a
 * frame closing the morning for the second class was silently not applied.
 *
 * Takes the two fields rather than a whole Placement, because pupilBufferOf
 * asks the same question of a MasterLesson — which is not one, and would
 * otherwise have needed the third copy of this line.
 */
export function groupsOf(lesson: {
  studentGroupId: string;
  extraGroupIds?: string[];
}): string[] {
  return [lesson.studentGroupId, ...(lesson.extraGroupIds ?? [])];
}

/**
 * Both teachers in the room, not just the one the lesson is filed under.
 *
 * Exported for the same reason its neighbour `groupsOf` is: the timetable's own
 * filter asked `lesson.teacherId === filter` and therefore hid every lesson a
 * teacher only CO-taught — and filed a lesson carrying only a coTeacherId
 * under "no teacher at all" in the per-teacher lanes. A second copy of this one
 * line in that file is how that stayed true.
 */
export function teacherIdsOf(placement: Placement): string[] {
  return [placement.teacherId, placement.coTeacherId ?? null].filter(
    (id): id is string => Boolean(id),
  );
}

/**
 * (class, subject) → the minutes its pupils are occupied outside the lesson.
 *
 * HOW A LESSON REACHES ITS REQUIREMENT. It cannot name one: MasterLesson has no
 * teachingRequirementId, in the API's schema any more than in lib/types.ts. What
 * it does carry is the pair a requirement is unique on within a läsår — group
 * and subject — which is the same key the API's own findConflicts maps buffers
 * with, and the same key admin/requirements indexes its matrix on.
 *
 * A lesson may reach SEVERAL rows, one per class attending it, and pupilBufferOf
 * takes the widest of them; the map is keyed per class because the timplan is
 * written per class, and it is the lesson that gathers them.
 *
 * Only the rows carrying a number go in. The overwhelmingly common map is
 * therefore empty, every lookup misses, and nothing about the clash check
 * changes.
 */
export type PupilBufferMap = Map<string, PupilBuffer>;

export function buildPupilBufferMap(
  requirements: Array<{
    studentGroupId: string;
    subjectId: string;
    minutesBefore: number;
    minutesAfter: number;
  }>,
): PupilBufferMap {
  const map: PupilBufferMap = new Map();
  for (const requirement of requirements) {
    if (requirement.minutesBefore === 0 && requirement.minutesAfter === 0) continue;
    map.set(`${requirement.studentGroupId}:${requirement.subjectId}`, {
      minutesBefore: requirement.minutesBefore,
      minutesAfter: requirement.minutesAfter,
    });
  }
  return map;
}

/**
 * The buffer a lesson inherits: the WIDEST minutesBefore and the widest
 * minutesAfter among the requirements of the classes attending it, for this
 * subject.
 *
 * One answer per lesson rather than one per class on it — the lesson has a
 * single pupil window, in the API's data model as in this one — but read off
 * every attending group and not only the primary one. The pupils of a visiting
 * class change and shower exactly as the host class does, and the lesson holds
 * all of them: taking the host's row alone would have let a guest class join an
 * idrott and be expected in its next lesson while it was still in the
 * omklädningsrummet.
 *
 * ERRING TOWARDS TOO LONG IS THE RIGHT DIRECTION. The two mistakes are not each
 * other's mirror. Blocking too long refuses a placement that would have worked,
 * and an admin sees why and can lower the number; blocking too little puts a
 * class in a lesson while half of it is still in the shower, and nothing says a
 * word.
 *
 * THE COST, so it is on the record: a guest class with a longer rule lengthens
 * the block for the host class as well. The host's own pupils are then held for
 * minutes no row of theirs asks for, and a host class that never invites
 * anybody is unaffected. Per-class windows on one lesson would be the
 * alternative, and that is a different model than the one the API, the solver
 * and this file share — one lesson, one pupil window.
 *
 * The gateway reads the same widest (master-lessons.service.ts, findConflicts).
 * The two must agree: if this one is the narrower, the grid offers a slot the
 * API then refuses; if it is the wider, the editor refuses what the API accepts.
 */
export function pupilBufferOf(
  buffers: PupilBufferMap | undefined,
  lesson: { studentGroupId: string; extraGroupIds?: string[]; subjectId: string },
): PupilBuffer | undefined {
  if (!buffers) return undefined;

  let widest: PupilBuffer | undefined;
  for (const groupId of groupsOf(lesson)) {
    const buffer = buffers.get(`${groupId}:${lesson.subjectId}`);
    if (buffer === undefined) continue;
    // Undefined until some attending class has a row, which keeps "no timplan
    // reaches this lesson" distinct from "0 minutes on both sides": absent is
    // what lets toPlacement produce the placement it always produced.
    widest =
      widest === undefined
        ? buffer
        : {
            minutesBefore: Math.max(widest.minutesBefore, buffer.minutesBefore),
            minutesAfter: Math.max(widest.minutesAfter, buffer.minutesAfter),
          };
  }
  return widest;
}

export function toPlacement(lesson: MasterLesson, buffers?: PupilBufferMap): Placement {
  // Spread rather than defaulted to 0, so a caller that knows nothing about the
  // timplan produces exactly the placement it always did.
  const buffer = pupilBufferOf(buffers, lesson);
  return {
    ...(buffer ?? {}),
    id: lesson.id,
    dayOfWeek: lesson.dayOfWeek,
    startMinutes: timeToMinutes(lesson.startTime),
    endMinutes: timeToMinutes(lesson.endTime),
    teacherId: lesson.teacherId,
    coTeacherId: lesson.coTeacherId,
    roomId: lesson.roomId,
    studentGroupId: lesson.studentGroupId,
    subjectId: lesson.subjectId,
    extraGroupIds: lesson.extraGroupIds,
    studentIds: lesson.studentIds,
    recurrence: lesson.recurrence,
    startDate: lesson.startDate,
    endDate: lesson.endDate,
  };
}

/** Whether two half-open minute spans [start, end) share a minute. */
export function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * The corridor of a lesson: its own group's, whose years a teaching group takes from its members (lib/grade-span.ts); 0 for a group whose
 * years are unknown, and for a school whose frames write none.
 */
export function corridorOfLesson(
  frames: readonly FrameTime[] | undefined,
  gradeSpanOf: Map<string, GradeSpan> | undefined,
  studentGroupId: string,
): number {
  return corridorOf(frames, gradeSpanOf?.get(studentGroupId));
}

/** What the pupils of two lessons that share no minute need between them for their ombyte and dusch: the earlier one's minutes after it plus the later one's before it. */
function pupilGapOf(a: Placement, b: Placement): number {
  const aFirst = b.startMinutes >= a.endMinutes;
  return aFirst ? (a.minutesAfter ?? 0) + (b.minutesBefore ?? 0) : (b.minutesAfter ?? 0) + (a.minutesBefore ?? 0);
}

/**
 * Whether two placements occupy the same PUPILS at any minute — each span
 * widened by its own buffer before the comparison.
 *
 * Both lessons' buffers count, and either can be what brings the two together:
 * the candidate's own dusch running into the next lesson, or the next lesson's
 * ombyte reaching back into the candidate. Absent means 0 on both sides, at
 * which point this is `overlaps` on the teaching spans.
 */
function pupilsOverlap(a: Placement, b: Placement, aCorridor = 0, bCorridor = 0): boolean {
  return overlaps(
    a.startMinutes - (a.minutesBefore ?? 0),
    a.endMinutes + (a.minutesAfter ?? 0) + aCorridor,
    b.startMinutes - (b.minutesBefore ?? 0),
    b.endMinutes + (b.minutesAfter ?? 0) + bCorridor,
  );
}

/**
 * groupId → the set of groups sharing at least one student with it. Mirrors
 * the `groupConflicts` relation the gateway sends to the scheduling engine —
 * the manual editor must forbid exactly what generation forbids, or a drag
 * can create the clash the solver just avoided.
 */
export type GroupConflictMap = Map<string, Set<string>> & {
  /**
   * The school's replacing groups (Ersättande grupper), when it has any: the
   * groups beside the relation that the check reads with each lesson's subject.
   * Absent at a school with none, and every answer is the relation's alone.
   */
  replacing?: ReplacingContext;
  /**
   * Delade salar (lib/shared-rooms-board.ts): of the candidate and the
   * placements beside it, the ones the candidate's room can hold together with
   * it, or undefined when the room is exclusive. Carried by the relation, which
   * every caller already hands the check, so the check takes no argument more
   * and a school with no shared room pays nothing: absent, every room holds one
   * lesson at a time, as it always did.
   */
  shared?: (candidate: Placement, others: readonly Placement[]) => ReadonlySet<Placement> | undefined;
};

/** What the clash check needs to apply lib/replacing-groups.ts. */
export interface ReplacingContext {
  /** groupId → the subject it replaces. */
  replaced: Map<string, string>;
  /** subjectId → the groups replacing it. */
  bySubject: Map<string, string[]>;
  /** pupil → their groups, for a named pupil's replacing groups. */
  groupsOfStudent: Map<string, Set<string>>;
  /**
   * groupId → its läsår. The page passes every läsår's groups, and last
   * year's SvA7 (its memberships kept as history by the rollover) takes
   * nobody off this year's svenska: a lesson's läsår is its own group's.
   */
  yearOf: Map<string, string>;
  /**
   * The teaching groups that are not halves: their members keep their own
   * lessons whatever they replace (keptByOf) — Svenska fördjupning keeps its
   * SvA pupils.
   */
  kept: Set<string>;
}

/**
 * Build the relation from home classes and teaching-group memberships, and
 * from a class's halves (Halvklasser, src/common/class-halves.ts): a half
 * pairs with its class and with every group of the class's pupils placed in
 * no half, and never with another half of its class.
 *
 * `halves` is the school's groups, or any of them: the halves among them are
 * read by halfOfId, and the groups replacing a subject (Ersättande grupper)
 * by replacesSubjectId, which travel with the relation for the check to read.
 */
export function buildGroupConflictMap(
  studentGroupOf: Map<string, string | null>,
  memberships: Array<{ studentId: string; studentGroupId: string }>,
  halves: ReadonlyArray<{
    id: string;
    kind?: string | null;
    halfOfId?: string | null;
    replacesSubjectId?: string | null;
    academicYearId?: string | null;
  }> = [],
): GroupConflictMap {
  const groupsByStudent = new Map<string, Set<string>>();
  const add = (studentId: string, groupId: string | null) => {
    if (!groupId) return;
    let set = groupsByStudent.get(studentId);
    if (!set) groupsByStudent.set(studentId, (set = new Set()));
    set.add(groupId);
  };
  for (const [studentId, homeId] of studentGroupOf) add(studentId, homeId);
  for (const row of memberships) add(row.studentId, row.studentGroupId);

  const relation: GroupConflictMap = new Map();
  const relate = (a: string, b: string) => {
    let set = relation.get(a);
    if (!set) relation.set(a, (set = new Set()));
    set.add(b);
  };
  for (const groups of groupsByStudent.values()) {
    for (const a of groups) {
      for (const b of groups) if (a !== b) relate(a, b);
    }
  }
  for (const half of halves) {
    const classId = half.halfOfId;
    if (!classId) continue;
    const own = new Set(halves.filter((other) => other.halfOfId === classId).map((other) => other.id));
    const pair = (group: string) => {
      if (own.has(group)) return;
      relate(group, half.id);
      relate(half.id, group);
    };
    pair(classId);
    for (const groups of groupsByStudent.values()) {
      if (groups.has(classId) && ![...groups].some((group) => own.has(group))) groups.forEach(pair);
    }
  }
  const replaced = replacedSubjectOf(halves);
  if (replaced.size > 0) {
    relation.replacing = {
      replaced,
      bySubject: replacingBySubject(replaced),
      groupsOfStudent: groupsByStudent,
      yearOf: yearsOf(halves),
      kept: new Set(halves.flatMap((group) => keptByOf(group) ?? [])),
    };
  }
  return relation;
}

/**
 * The keys a placement's groups answer for (lib/replacing-groups.ts): its
 * groups themselves without a replacing group or without its subject.
 */
function keysOf(placement: Placement, relation: GroupConflictMap | undefined): string[] {
  const groups = groupsOf(placement);
  const replacing = relation?.replacing;
  const scope = replacing && placement.subjectId ? scopeOf({ ...placement, subjectId: placement.subjectId }, replacing) : null;
  if (!replacing || !scope) return groups;
  return pupilKeysOf(
    scope,
    replacing.bySubject,
    (a, b) => relation.get(a)?.has(b) ?? false,
    replacingGroupsOfNamed(placement.studentIds ?? [], (pupil) => replacing.groupsOfStudent.get(pupil) ?? [], replacing.replaced),
    replacing.yearOf,
  );
}

/**
 * A placement as the rule reads it: its subject, its groups, its own group's
 * läsår and keptBy. Null when the läsår is unknown: a lesson the rule cannot
 * place in a year takes nobody off, and its groups answer for themselves.
 */
function scopeOf(placement: Placement & { subjectId: string }, replacing: ReplacingContext) {
  const year = replacing.yearOf.get(placement.studentGroupId);
  if (!year) return null;
  const keptBy = replacing.kept.has(placement.studentGroupId) ? placement.studentGroupId : undefined;
  return {
    subjectId: placement.subjectId,
    groupIds: groupsOf(placement),
    academicYearId: year,
    ...(keptBy ? { keptBy } : {}),
  };
}

/** Is a pupil whose class is on the placement taken off it by a replacing group of theirs? */
function elsewhere(studentId: string, placement: Placement, relation: GroupConflictMap | undefined): boolean {
  const replacing = relation?.replacing;
  if (!replacing || !placement.subjectId) return false;
  const scope = scopeOf({ ...placement, subjectId: placement.subjectId }, replacing);
  if (!scope) return false;
  const groups = replacing.groupsOfStudent.get(studentId) ?? [];
  return leavesLesson(replacementsOf(groups, replacing.replaced, replacing.yearOf), scope, false, groups);
}

function groupsShareStudents(
  aGroups: string[],
  bGroups: string[],
  relation?: GroupConflictMap,
): boolean {
  if (!relation) return false;
  return aGroups.some((a) => {
    const set = relation.get(a);
    return set !== undefined && bGroups.some((b) => set.has(b));
  });
}

/**
 * The weekly rows that close the placement's own hour, in the order they are given: one AVAILABILITY hit of validatePlacement each. The
 * krocklista asks it to say WHICH rule closed the hour (a teacher's, a room's, a class's or a year's), as the judge of a hand edit does,
 * which the grid's one kind does not.
 */
export function closingConstraints(
  candidate: Placement,
  constraints: AvailabilityConstraint[],
  gradeSpanOf?: Map<string, GradeSpan>,
): AvailabilityConstraint[] {
  const closed: AvailabilityConstraint[] = [];
  for (const constraint of constraints) {
    if (constraint.type !== "UNAVAILABLE") continue;
    if (constraint.date !== null) continue; // one-off dates act at publish time
    // A rule with no weekday applies to EVERY teaching day — the engine reads
    // it that way (TimeGrid.window_to_absolute_range), and this line used to
    // read it as applying to none, because `null !== 1`. The rules page cannot
    // create such a row today, so this is a divergence closed before it is
    // reached rather than a bug anyone has hit.
    if (constraint.dayOfWeek !== null && constraint.dayOfWeek !== candidate.dayOfWeek) {
      continue;
    }

    const applies =
      (constraint.resourceType === "TEACHER" &&
        constraint.userId !== null &&
        teacherIdsOf(candidate).includes(constraint.userId)) ||
      (constraint.resourceType === "ROOM" &&
        candidate.roomId !== null &&
        constraint.roomId === candidate.roomId) ||
      (constraint.resourceType === "STUDENT_GROUP" &&
        constraint.studentGroupId !== null &&
        groupsOf(candidate).includes(constraint.studentGroupId)) ||
      // A year rule names no row at all — it carries a span instead, and
      // reaches whichever groups overlap it. Without this branch it matched
      // nothing: the solver refused to place åk 4 after 15:00 while this
      // function let a lesson be dragged there and reported no conflict.
      (constraint.resourceType === "GRADE_LEVEL" &&
        groupsOf(candidate).some((groupId) =>
          spanMeetsRule(gradeSpanOf?.get(groupId), constraint),
        ));
    if (!applies) continue;

    if (
      overlaps(
        candidate.startMinutes,
        candidate.endMinutes,
        timeToMinutes(constraint.startTime),
        timeToMinutes(constraint.endTime),
      )
    ) {
      closed.push(constraint);
    }
  }
  return closed;
}

/**
 * Validates a single placement against the rest of the timetable and the
 * weekly UNAVAILABLE constraints. `others` should contain all lessons of the
 * academic year; the placement's own id is skipped automatically.
 */
export function validatePlacement(
  candidate: Placement,
  others: Placement[],
  constraints: AvailabilityConstraint[],
  /** studentId → their class id; enables participant-aware validation. */
  studentGroupOf?: Map<string, string | null>,
  /** Groups sharing students (see buildGroupConflictMap). */
  groupConflicts?: GroupConflictMap,
  /**
   * groupId → the years it holds, for GRADE_LEVEL rules.
   *
   * Omitted, year rules are skipped rather than guessed at — which is what this
   * function did for every caller until now, silently. See buildGradeSpans.
   */
  gradeSpanOf?: Map<string, GradeSpan>,
  /**
   * The school's ramtider. Omitted, frames are not checked — which is what
   * every caller did before they existed, and the honest reading of a list
   * that has not loaded yet. An empty array is a different fact: a school with
   * no frames, where every hour is inside the day.
   */
  frames?: FrameTime[],
  /**
   * The lunch each group was given, by groupId and weekday.
   *
   * Omitted, meals are not checked. A band drawn on the grid with no validator
   * behind it looks like a rule and behaves like decoration: the lesson lands
   * on top of the meal, the stripe still shows, and nothing says a word.
   */
  lunchOf?: LunchOf,
  /**
   * The school's room locks, and the lesson's subject and stage to read them
   * with. Omitted, locks are not checked.
   *
   * MUST NOT BE PASSED TO THE DRAG PREDICATE. validateChange treats any hit as
   * a refusal and builds its candidate with the lesson's CURRENT room, since a
   * drag moves time and not place. Feed a room lock into it and the day a
   * school writes one, every lesson of that subject already sitting elsewhere
   * becomes undraggable in time — silently, for a reason unrelated to the move.
   * A lock violation is a visible conflict; see detectConflicts.
   */
  roomLock?: RoomLockCheck,
  /**
   * The weeks of the läsår no lesson is written in (lib/closed-weeks.ts): two lessons that can meet
   * only in such weeks — an autumn lesson to the 10th of January and a spring lesson from the 4th share
   * a jullov — are no clash, as the API's findConflicts and the publish gate read them. Omitted, every
   * week is one with school, as it was.
   */
  closedWeeks?: ClosedWeeks,
): ConflictHit[] {
  const hits: ConflictHit[] = [];
  // What the candidate's room holds beside it, asked once and only of a shared
  // room (Delade salar, GroupConflictMap.shared).
  let held: ReadonlySet<Placement> | undefined;
  // Växlingstiden: asked only at a school whose frames write one, and said after the clashes and the weekly rules, as the judge ranks it.
  const corridors = corridorOf(frames, EVERY_YEAR) > 0;
  const own = corridors ? corridorOfLesson(frames, gradeSpanOf, candidate.studentGroupId) : 0;
  const tooClose: ConflictHit[] = [];

  for (const other of others) {
    if (candidate.id !== null && other.id === candidate.id) continue;
    if (other.dayOfWeek !== candidate.dayOfWeek) continue;

    /**
     * THE EXACT half-open test the check has always used, and the only one the
     * teacher and the room arms below are allowed to see.
     *
     * A DECISION, NOT AN OVERSIGHT. The buffer blocks the PUPILS. The
     * idrottslärare neither changes nor showers with the class and may teach the
     * slot on either side; the gymnastiksal stands empty for those same minutes,
     * because the children are in the omklädningsrummet and not in it. Widening
     * these two arms would cost an idrottslärare a third of a teachable week and
     * make a scarce hall unbookable around every lesson — refusing placements
     * that are perfectly true. The API reasons its own two arms out the same way
     * (master-lessons.service.ts, shareTheClock), and so does the solver's room
     * arm; this file exists to say what they say.
     */
    const shareTheClock = overlaps(
      candidate.startMinutes,
      candidate.endMinutes,
      other.startMinutes,
      other.endMinutes,
    );
    // Wider whenever either lesson carries a buffer, and identical to
    // shareTheClock when neither does — which is every school today.
    const sharePupilTime = pupilsOverlap(candidate, other);
    // Closer than the corridor without sharing a minute: each lesson and its corridor after it, for the pupils their own minutes too
    // (added, not the wider of the two). A pair that clashes by the clock, or for the pupils by the buffers, is that clash and no other.
    const theirs = corridors && !shareTheClock ? corridorOfLesson(frames, gradeSpanOf, other.studentGroupId) : 0;
    const bodiesClose =
      corridors &&
      !shareTheClock &&
      overlaps(candidate.startMinutes, candidate.endMinutes + own, other.startMinutes, other.endMinutes + theirs);
    const pupilsClose = corridors && !sharePupilTime && pupilsOverlap(candidate, other, own, theirs);
    if (!shareTheClock && !sharePupilTime && !pupilsClose) continue;

    // Sharing a time slot is only a clash if some week holds both: slöjd on
    // odd weeks and hemkunskap on even weeks may share slot, room and teacher.
    if (!weeksCanOverlap(candidate, other)) continue;
    // ... in a week anybody sits: two that meet only in a lov's weeks are no double booking.
    if (meetOnlyInClosedWeeks(candidate, other, closedWeeks, candidate.dayOfWeek)) continue;

    // The earlier lesson's corridor is the one that is broken.
    const closeFor = (resource: "TEACHER" | "ROOM" | "GROUP") =>
      tooClose.push({
        kind: "CHANGEOVER",
        otherLessonId: other.id ?? undefined,
        resource,
        minutes: other.startMinutes >= candidate.startMinutes ? own : theirs,
      });

    const candidateTeachers = teacherIdsOf(candidate);
    const otherTeachers = teacherIdsOf(other);
    const sameTeacher = candidateTeachers.some((id) => otherTeachers.includes(id));
    if (shareTheClock && sameTeacher) {
      hits.push({ kind: "TEACHER", otherLessonId: other.id ?? undefined });
    } else if (bodiesClose && sameTeacher) {
      closeFor("TEACHER");
    }
    const sameRoom = Boolean(candidate.roomId) && other.roomId === candidate.roomId;
    if (shareTheClock && sameRoom && !(held ??= groupConflicts?.shared?.(candidate, others))?.has(other)) {
      hits.push({ kind: "ROOM", otherLessonId: other.id ?? undefined });
    }
    // A room has no corridor: the engine pads none, and the gateway's judge asks none of it.
    const candidateGroups = groupsOf(candidate);
    const otherGroups = groupsOf(other);
    const groupClash = groupConflicts?.replacing
      ? // Ersättande grupper: SvA7's lessons and 7A's svenska share no pupil.
        keysOf(candidate, groupConflicts).some((a) =>
          keysOf(other, groupConflicts).some((b) => keysShare(a, b, (x, y) => groupConflicts.get(x)?.has(y) ?? false)),
        )
      : candidateGroups.some((groupId) => otherGroups.includes(groupId)) ||
        // Distinct groups, shared students: 7A vs Ma71. Same hard clash.
        groupsShareStudents(candidateGroups, otherGroups, groupConflicts);

    // Individual participants: busy when their own class attends the other
    // lesson, when they attend it individually, or symmetric.
    const otherStudents = other.studentIds ?? [];
    const candidateStudents = candidate.studentIds ?? [];
    const studentBusy =
      candidateStudents.some((studentId) => {
        if (otherStudents.includes(studentId)) return true;
        const home = studentGroupOf?.get(studentId);
        return Boolean(home && otherGroups.includes(home)) && !elsewhere(studentId, other, groupConflicts);
      }) ||
      otherStudents.some((studentId) => {
        const home = studentGroupOf?.get(studentId);
        return Boolean(home && candidateGroups.includes(home)) && !elsewhere(studentId, candidate, groupConflicts);
      });

    // One clash with this lesson is one hit, whichever check found it. The
    // checks overlap by design — a class and one of its own students in both
    // lessons trips all of them — and a caller counting raw hits would
    // otherwise read one clash as two.
    //
    // The pupil arm, and the ONLY arm the buffer widens: `sharePupilTime`
    // rather than `shareTheClock`. A lesson can reach this point on the wider
    // test alone, in which case the groups clash and the clocks do not, and the
    // hit says so — see ConflictHit.pupilBufferOnly for why the kind cannot.
    if (sharePupilTime && (groupClash || studentBusy)) {
      hits.push({
        kind: "GROUP",
        otherLessonId: other.id ?? undefined,
        ...(shareTheClock
          ? {}
          : {
              pupilBufferOnly: true as const,
              // What the pupils need between the two: the earlier lesson's minutes after it and the later one's before it (the sum `pupilsOverlap` widens each side by).
              ...(pupilGapOf(candidate, other) > 0 ? { pupilMinutes: pupilGapOf(candidate, other) } : {}),
            }),
      });
    } else if (pupilsClose && (groupClash || studentBusy)) {
      closeFor("GROUP");
    }
  }

  hits.push(...closingConstraints(candidate, constraints, gradeSpanOf).map((): ConflictHit => ({ kind: "AVAILABILITY" })));
  hits.push(...tooClose);

  // The day's edge (src/swaps/changeover.ts marginPastTheDay): no ombyte before 08:00, no dusch and corridor after 18:00. A rule of the school day, so asked where the
  // ramtider are, as FRAME is: a caller without them (the publish gate's mirror, year-clashes.contract.test.ts) is asked of clashes only.
  const lead = Math.ceil((candidate.minutesBefore ?? 0) / 5) * 5;
  const tail = Math.ceil((candidate.minutesAfter ?? 0) / 5) * 5 + own;
  const past = lead > 0 && candidate.startMinutes - lead < 480 ? lead : tail > 0 && candidate.endMinutes + tail > 1080 ? tail : 0;
  if (past && frames !== undefined) hits.push({ kind: "CHANGEOVER", resource: "DAY", minutes: past });

  // The frames last, so a lesson that is both double-booked and outside the
  // day reports the booking first — that is the one whose fix is unambiguous.
  if (
    frames !== undefined &&
    breaksFrame(
      frames,
      groupsOf(candidate),
      gradeSpanOf,
      candidate.dayOfWeek,
      candidate.startMinutes,
      candidate.endMinutes,
    )
  ) {
    hits.push({ kind: "FRAME" });
  }

  // The meal last of all. A lesson dropped on a class's own lunch is a real
  // clash — the children are in the dining hall — but it is the one the school
  // is most likely to want anyway, so it reports after everything else.
  if (lunchOf !== undefined) {
    for (const groupId of groupsOf(candidate)) {
      // A class may eat at another time in another part of the läsår, so a
      // day can hold several meals; the lesson is held to those of its own weeks.
      const meals = lunchOf.get(`${groupId}:${candidate.dayOfWeek}`);
      const clash = (Array.isArray(meals) ? meals : meals ? [meals] : []).some(
        (meal: Meal) =>
          mealMeetsWindow(meal, candidate) &&
          overlaps(candidate.startMinutes, candidate.endMinutes, meal.startMinutes, meal.endMinutes),
      );
      if (clash) {
        hits.push({ kind: "LUNCH" });
        break;
      }
    }
  }

  // The room the school locked. Last, because it is the one hit that says
  // nothing about WHEN the lesson is — it would be just as true at any other
  // time, and a reader scanning a list wants the time clashes first.
  if (roomLock !== undefined && roomLock(candidate)) {
    hits.push({ kind: "ROOM_LOCK" });
  }

  return hits;
}

/** Whether this placement sits in a room its subject's locks forbid. */
export type RoomLockCheck = (placement: Placement) => boolean;

/**
 * Detects every existing conflict on the grid. Returns a map of lessonId →
 * conflict hits (empty map means a clean timetable). O(n²) per weekday, which
 * is fine for realistic school sizes (a few thousand weekly lessons).
 */
export function detectConflicts(
  lessons: MasterLesson[],
  constraints: AvailabilityConstraint[],
  studentGroupOf?: Map<string, string | null>,
  groupConflicts?: GroupConflictMap,
  /** groupId → the years it holds; without it GRADE_LEVEL rules are skipped. */
  gradeSpanOf?: Map<string, GradeSpan>,
  /** The school's ramtider; without them frames are not checked. */
  frames?: FrameTime[],
  /** Each group's meal by `groupId:weekday`; without it meals are not checked. */
  lunchOf?: LunchOf,
  /** The school's room locks; without them locks are not checked. */
  roomLock?: RoomLockCheck,
  /**
   * The pupils' ombyte and dusch per (class, subject). Without it the buffers
   * are not checked — which is what every caller did before they existed.
   *
   * Passed here rather than baked into the lessons, because this function maps
   * them to placements itself: a caller has no seam to inject them through.
   */
  pupilBuffers?: PupilBufferMap,
  /** The weeks no lesson is written in; see validatePlacement. Without them every week has school. */
  closedWeeks?: ClosedWeeks,
): Map<string, ConflictHit[]> {
  const placements = lessons.map((lesson) => toPlacement(lesson, pupilBuffers));
  const result = new Map<string, ConflictHit[]>();

  for (const placement of placements) {
    const hits = validatePlacement(
      placement,
      placements,
      constraints,
      studentGroupOf,
      groupConflicts,
      gradeSpanOf,
      frames,
      lunchOf,
      roomLock,
      closedWeeks,
    );
    if (hits.length > 0 && placement.id) {
      result.set(placement.id, hits);
    }
  }

  return result;
}

/** Deduplicated conflict kinds for one lesson (for compact badge rendering). */
export function conflictKinds(hits: ConflictHit[]): ConflictKind[] {
  return [...new Set(hits.map((hit) => hit.kind))];
}
