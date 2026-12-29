// The timetable's two searches for a free time: the nearest slots a refused
// drop could go to instead (suggestPlacements), and the times a set of classes
// and a teacher are free together (findOpenSlots, the create dialog's
// slot finder).
//
// Moved out of lib/conflicts.ts. Both run only after a refused drop or a press
// of the slot finder, never to draw the grid, while lib/conflicts.ts is in the
// timetable route's first load because the grid's red/green feedback needs
// it. The page reaches these through components/schedule/lesson-dialogs.ts, the
// chunk it fetches right after mounting, so they cost the route nothing.

import { searchedLength } from "@/lib/end-follows-start";
import type { AvailabilityConstraint, MasterLesson, TeachingRequirement } from "@/lib/types";
import {
  groupsOf,
  overlaps,
  teacherIdsOf,
  validatePlacement,
  type Placement,
} from "@/lib/conflicts";
import { timeToMinutes } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Smart placement suggestions ("magic move")
// ---------------------------------------------------------------------------

export interface PlacementSuggestion {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  /** Lower = closer to the requested slot. */
  score: number;
}

/**
 * Finds the nearest conflict-free slots for a lesson, preserving its
 * duration. Scans the week on a fixed step and ranks results by distance
 * from the requested placement (same-day placements rank first).
 *
 * WHO SAYS A SLOT IS FREE. Given `allows`, it is the caller's own judge and nothing
 * here: the page hands the drag control's predicate (validateChange), so that a
 * time offered after a refused drop is a time the drag lets through. Left to
 * itself the search asked validatePlacement for the clash rule and the weekly
 * rows only, and offered a time the class eats in, a time outside its stage's
 * ramtid, a time a year rule closes (post mr-3): the facts the drag is held
 * to were never given to it, and a second list of them would drift again.
 * Without `allows` (the tests of the search alone) it keeps that reading.
 */
export function suggestPlacements(
  candidate: Placement,
  others: Placement[],
  constraints: AvailabilityConstraint[],
  options?: {
    dayStartMinutes?: number;
    dayEndMinutes?: number;
    days?: number[];
    stepMinutes?: number;
    limit?: number;
    studentGroupOf?: Map<string, string | null>;
    /** Whether the lesson may stand at the attempted place: the caller's own judge. Replaces `others`, `constraints` and `studentGroupOf`. */
    allows?: (attempt: Placement) => boolean;
  },
): PlacementSuggestion[] {
  const dayStart = options?.dayStartMinutes ?? 8 * 60;
  const dayEnd = options?.dayEndMinutes ?? 17 * 60;
  const days = options?.days ?? [1, 2, 3, 4, 5];
  const step = options?.stepMinutes ?? 15;
  const limit = options?.limit ?? 5;
  const duration = candidate.endMinutes - candidate.startMinutes;

  const suggestions: PlacementSuggestion[] = [];

  for (const day of days) {
    for (let start = dayStart; start + duration <= dayEnd; start += step) {
      if (
        day === candidate.dayOfWeek &&
        start === candidate.startMinutes
      ) {
        continue; // the (conflicting) requested slot itself
      }
      const attempt: Placement = {
        ...candidate,
        dayOfWeek: day,
        startMinutes: start,
        endMinutes: start + duration,
      };
      if (
        options?.allows
          ? !options.allows(attempt)
          : validatePlacement(attempt, others, constraints, options?.studentGroupOf).length > 0
      ) {
        continue;
      }

      const dayDistance = Math.abs(day - candidate.dayOfWeek);
      const timeDistance = Math.abs(start - candidate.startMinutes);
      suggestions.push({
        dayOfWeek: day,
        startMinutes: start,
        endMinutes: start + duration,
        score: dayDistance * 1440 + timeDistance,
      });
    }
  }

  return suggestions.sort((a, b) => a.score - b.score).slice(0, limit);
}

// ---------------------------------------------------------------------------
// Open-slot finder ("when can these classes meet, and with which teacher?")
// ---------------------------------------------------------------------------

export interface OpenSlotMatch {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  teacherId: string;
  /** false = the class's assigned subject teacher; true = free fallback. */
  isFallback: boolean;
}

function groupFreeAt(
  groupId: string,
  dayOfWeek: number,
  startMinutes: number,
  endMinutes: number,
  placements: Placement[],
  constraints: AvailabilityConstraint[],
): boolean {
  for (const placement of placements) {
    if (placement.dayOfWeek !== dayOfWeek) continue;
    if (!groupsOf(placement).includes(groupId)) continue;
    // Widened by the EXISTING lesson's own buffer, which is the half this
    // function can know: the class is still in the omklädningsrummet after its
    // idrott, so the twenty minutes after it are not a slot the class can meet
    // in. The buffer of the lesson being PLANNED is not knowable here — the
    // subject is being picked in the dialog and may have no requirement for
    // these groups yet — so a slot this offers is still checked by
    // validatePlacement when the lesson is actually placed.
    //
    // teacherFreeAt below is deliberately NOT widened, for the reason
    // validatePlacement states at shareTheClock.
    if (
      overlaps(
        startMinutes,
        endMinutes,
        placement.startMinutes - (placement.minutesBefore ?? 0),
        placement.endMinutes + (placement.minutesAfter ?? 0),
      )
    ) {
      return false;
    }
  }
  for (const constraint of constraints) {
    if (constraint.type !== "UNAVAILABLE" || constraint.date !== null) continue;
    if (constraint.dayOfWeek !== dayOfWeek) continue;
    if (constraint.resourceType !== "STUDENT_GROUP") continue;
    if (constraint.studentGroupId !== groupId) continue;
    if (
      overlaps(
        startMinutes,
        endMinutes,
        timeToMinutes(constraint.startTime),
        timeToMinutes(constraint.endTime),
      )
    ) {
      return false;
    }
  }
  return true;
}

function teacherFreeAt(
  teacherId: string,
  dayOfWeek: number,
  startMinutes: number,
  endMinutes: number,
  placements: Placement[],
  constraints: AvailabilityConstraint[],
): boolean {
  for (const placement of placements) {
    if (placement.dayOfWeek !== dayOfWeek) continue;
    if (!teacherIdsOf(placement).includes(teacherId)) continue;
    if (overlaps(startMinutes, endMinutes, placement.startMinutes, placement.endMinutes)) {
      return false;
    }
  }
  for (const constraint of constraints) {
    if (constraint.type !== "UNAVAILABLE" || constraint.date !== null) continue;
    if (constraint.dayOfWeek !== dayOfWeek) continue;
    if (constraint.resourceType !== "TEACHER" || constraint.userId !== teacherId) {
      continue;
    }
    if (
      overlaps(
        startMinutes,
        endMinutes,
        timeToMinutes(constraint.startTime),
        timeToMinutes(constraint.endTime),
      )
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Finds slots where EVERY given class is free, paired with a teacher:
 * assigned subject teachers are tried first for each slot; when none of them
 * is free, any other free teacher of the subject is offered as a fallback.
 * Assigned-teacher matches always rank before fallback matches.
 */
export function findOpenSlots(options: {
  /**
   * Whether the lesson may stand in the slot at all: the caller's own judge, asked of every slot the classes are free in. The slot
   * finder knew the clash rule's weekly rows and the classes' own hours and none of the board's, and offered a time the class eats in or
   * its stage's ramtid closes, which the create refuses (E1: the same judge as a drag's).
   *
   * Asked once more with the teacher about to be offered: the teacher's växlingstid is the judge's, and teacherFreeAt reads the clock only.
   */
  allows?: (slot: { dayOfWeek: number; startMinutes: number; endMinutes: number; teacherId?: string }) => boolean;
  studentGroupIds: string[];
  /** Individual students who must also be free (their class + electives). */
  participantStudentIds?: string[];
  /** studentId → their class id (for participant availability). */
  studentGroupOf?: Map<string, string | null>;
  durationMinutes: number;
  /** Teachers assigned to this subject for the given classes (requirements). */
  primaryTeacherIds: string[];
  /** Other teachers who teach the subject (any class). */
  fallbackTeacherIds: string[];
  placements: Placement[];
  constraints: AvailabilityConstraint[];
  days?: number[];
  dayStartMinutes?: number;
  dayEndMinutes?: number;
  stepMinutes?: number;
  limit?: number;
}): OpenSlotMatch[] {
  const days = options.days ?? [1, 2, 3, 4, 5];
  const dayStart = options.dayStartMinutes ?? 8 * 60;
  const dayEnd = options.dayEndMinutes ?? 17 * 60;
  const step = options.stepMinutes ?? 15;
  const limit = options.limit ?? 8;
  const duration = options.durationMinutes;

  const primary = [...new Set(options.primaryTeacherIds)];
  const fallback = [...new Set(options.fallbackTeacherIds)].filter(
    (id) => !primary.includes(id),
  );

  const primaryMatches: OpenSlotMatch[] = [];
  const fallbackMatches: OpenSlotMatch[] = [];

  const participants = options.participantStudentIds ?? [];
  const effectiveGroupIds = [
    ...new Set([
      ...options.studentGroupIds,
      ...participants
        .map((studentId) => options.studentGroupOf?.get(studentId) ?? null)
        .filter((groupId): groupId is string => Boolean(groupId)),
    ]),
  ];

  for (const day of days) {
    for (let start = dayStart; start + duration <= dayEnd; start += step) {
      const end = start + duration;

      const allGroupsFree = effectiveGroupIds.every((groupId) =>
        groupFreeAt(groupId, day, start, end, options.placements, options.constraints),
      );
      if (!allGroupsFree) continue;
      if (options.allows && !options.allows({ dayOfWeek: day, startMinutes: start, endMinutes: end })) continue;

      // Electives: a participant may also be individually booked elsewhere.
      const participantBusy =
        participants.length > 0 &&
        options.placements.some(
          (placement) =>
            placement.dayOfWeek === day &&
            overlaps(start, end, placement.startMinutes, placement.endMinutes) &&
            (placement.studentIds ?? []).some((id) => participants.includes(id)),
        );
      if (participantBusy) continue;

      const teacherFits = (teacherId: string): boolean =>
        teacherFreeAt(teacherId, day, start, end, options.placements, options.constraints) &&
        (options.allows?.({ dayOfWeek: day, startMinutes: start, endMinutes: end, teacherId }) ?? true);

      const freePrimary = primary.find(teacherFits);
      if (freePrimary) {
        primaryMatches.push({
          dayOfWeek: day,
          startMinutes: start,
          endMinutes: end,
          teacherId: freePrimary,
          isFallback: false,
        });
        continue;
      }

      const freeFallback = fallback.find(teacherFits);
      if (freeFallback) {
        fallbackMatches.push({
          dayOfWeek: day,
          startMinutes: start,
          endMinutes: end,
          teacherId: freeFallback,
          isFallback: true,
        });
      }
    }
  }

  return [...primaryMatches, ...fallbackMatches].slice(0, limit);
}

/**
 * Lägg till's slot finder: the open slots for the lesson being added, from its
 * classes and pupils, the subject's teachers on the timplan and the length
 * the dialog holds.
 *
 * The timplan's teachers for these classes are tried first and the subject's
 * other teachers after; a length the dialog does not hold yet is an hour, and
 * the weekend is searched only at a school that teaches on one. Here rather
 * than in the page, so that it arrives with the search it feeds.
 */
export function openSlotsFor(
  draft: {
    subjectId: string;
    studentGroupId: string;
    extraGroupIds: string[];
    studentIds: string[];
    startTime: string;
    endTime: string;
    /** What the window has kept of the length (lib/end-follows-start.ts). */
    lengthMinutes?: number;
  },
  context: {
    requirements: TeachingRequirement[];
    lessons: MasterLesson[];
    studentGroupOf: Map<string, string | null>;
    placements: Placement[];
    constraints: AvailabilityConstraint[];
    /** See findOpenSlots: the page hands the drag control's own judge, for a lesson that is not stored yet. */
    allows?: (slot: { dayOfWeek: number; startMinutes: number; endMinutes: number; teacherId?: string }) => boolean;
  },
): OpenSlotMatch[] {
  const groupIds = [draft.studentGroupId, ...draft.extraGroupIds];

  const subjectRequirements = context.requirements.filter(
    (requirement) => requirement.subjectId === draft.subjectId,
  );
  const primaryTeacherIds = subjectRequirements
    .filter((requirement) => groupIds.includes(requirement.studentGroupId))
    .flatMap((requirement) => [requirement.teacherId, requirement.coTeacherId])
    .filter((id): id is string => Boolean(id));
  const fallbackTeacherIds = subjectRequirements
    .flatMap((requirement) => [requirement.teacherId, requirement.coTeacherId])
    .filter((id): id is string => Boolean(id));

  // Never End minus midnight for a Start that is empty (A11y-3): the window's button is off when there is no length, and an hour is the last resort here.
  const duration = searchedLength(draft) ?? 60;
  const hasWeekend = context.lessons.some((lesson) => lesson.dayOfWeek > 5);

  return findOpenSlots({
    studentGroupIds: groupIds,
    participantStudentIds: draft.studentIds,
    studentGroupOf: context.studentGroupOf,
    durationMinutes: duration,
    primaryTeacherIds,
    fallbackTeacherIds,
    placements: context.placements,
    constraints: context.constraints,
    ...(context.allows ? { allows: context.allows } : {}),
    days: hasWeekend ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5],
  });
}
