// Byten och flyttar (G1): the swaps and chains of three the gateway offers a
// picked lesson, and their apply (src/swaps). Kept apart from lib/queries.ts:
// only the swap dialog, itself fetched on the first press of "Föreslå byten",
// reads these, and a timetable page that never asks should not carry them.

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { LayAnswer, LayBody } from "@/lib/board-tray";
import type { StaffingWarning } from "@/lib/types";

export interface SwapSlot {
  dayOfWeek: number;
  /** Minutes after midnight. */
  startMinutes: number;
  endMinutes: number;
}

export interface SwapMove {
  lessonId: string;
  from: SwapSlot;
  to: SwapSlot;
  /**
   * Annan ledig sal (E5a): the lesson also changes room, because its own is held at the new time and another that fits is free. Sent only for a
   * question that asked for it (`makeRoom.otherRooms`), and to be sent back to the apply as it came: the gateway judges the lesson in the room it is
   * given, and writes it there. Absent when the lesson keeps its room. In an undo, the same move reversed: `from` is the room it stands in now.
   */
  room?: { from: string; to: string };
}

/**
 * Why a lesson stands beside another and goes with it.
 *
 *   BLOCK       a member of the same parallel block
 *   SAME_TIMES  a block on this one's times
 *   HALF        the other half of the class (the rotation)
 *   REPLACING   a replacing group and the class lesson it replaces
 */
export type ParallelKind = "BLOCK" | "SAME_TIMES" | "HALF" | "REPLACING";

export interface ParallelLink {
  kind: ParallelKind;
  lessonId: string;
  viaLessonId: string;
}

export type SoftCode =
  | "PUPIL_GAPS"
  | "TEACHER_GAPS"
  | "DISTRIBUTION"
  | "TEACHER_DAY"
  | "MOVED_LESSONS";

export interface SoftCost {
  code: SoftCode;
  unit: "MINUTES" | "BREACHES" | "LESSONS";
  before: number;
  after: number;
  delta: number;
}

export type HardCode = "CLASH" | "FRAME" | "LUNCH" | "GRADE_RULE" | "RAST" | "DAY_CAP" | "RAST_BEFORE" | "DISTRIBUTION" | "TEACHER_DAY_MINUTES" | "TEACHER_DAYS" | "TEACHER_LUNCH" | "TEACHER_DAILY_REST" | "OTHER_SCHOOL" | "PLACEMENT";

export interface ExternalTouch {
  kind: "SHARED_TEACHER" | "ROOM_LENT" | "ROOM_BORROWED";
  lessonId: string;
  /** Our teacher or room. */
  resourceId: string;
  schools: string[];
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
}

export interface SwapLessonView {
  id: string;
  subjectName: string;
  groupName: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  isLocked: boolean;
}

export interface SwapProposal {
  id: string;
  /** MAKE_ROOM (E5a, Gör plats): what had to move for a lesson to stand at a time. */
  kind: "SWAP" | "CHAIN" | "MAKE_ROOM";
  moves: SwapMove[];
  parallels: Array<ParallelLink & { outcome: "FOLLOWS" }>;
  external: ExternalTouch[];
  hard: HardCode[];
  soft: SoftCost[];
  lessons: SwapLessonView[];
  /**
   * Published calendar lessons that applying it would REMOVE instead of move
   * (a lesson carried to a time that has begun), with their vikarie, lesson log
   * and homework. Undo puts the timetable's lessons back, not these.
   */
  removedCalendarLessons: number;
  /** MAKE_ROOM: the level of each lesson that moves, by lesson id: 0 is the picked one, 1 what stood in its way, and so on. */
  levels?: Record<string, number>;
  /** MAKE_ROOM: the deepest level. */
  depth?: number;
  /**
   * MAKE_ROOM for a lesson that stands nowhere (a brick, a lesson on the tray): where it is laid once the moves have made room. It is not
   * among `moves`, which are the lessons that stand and have to go.
   */
  lay?: {
    lessonId: string | null;
    subjectName: string;
    groupName: string;
    teacherId: string | null;
    coTeacherId: string | null;
    roomId: string | null;
    slot: SwapSlot;
  };
}

export interface SwapSuggestion {
  lessonId: string;
  academicYearId: string;
  unit: { lessonIds: string[]; links: ParallelLink[] };
  selectedLocked: boolean;
  proposals: SwapProposal[];
  immovable?: "PARKED" | "NOT_PLACED" | "PLACED" | "EXEMPT";
  /** Gör plats: what the asked time holds, and why nothing could be offered when that is known beforehand. */
  makeRoom?: {
    target: SwapSlot;
    /** What stands at the time, a unit at a time: `lockedLessonIds` the members that are locked, and `releasableLessonIds` those among them that *Lås upp* hands to the engine (E20). Absent from a gateway before E20. */
    blockers: Array<{ lessonIds: string[]; subjectName: string; groupName: string; isLocked: boolean; lockedLessonIds?: string[]; releasableLessonIds?: string[] }>;
    stuck?: "CLOSED" | "LOCKED_IN_THE_WAY" | "TOO_MANY";
    depth: number;
    landingsCut: boolean;
  };
  stats: {
    partners: number;
    candidates: number;
    judged: number;
    refused: number;
    /** The time budget or the candidate cap ended the search: there may be more proposals. */
    truncated: boolean;
    chainsCut: boolean;
    elapsedMs: number;
    phasesMs: { read: number; index: number; warm: number; search: number };
  };
}

/** Byt plats: the judge's reason a lesson cannot stand where the other of a swap of two stands. */
export interface SwapPairRefusal {
  lessonId: string;
  reason: string;
  params: Record<string, string | number>;
  text: string;
}

/** Byt plats: two marked lessons that each take the other's start. */
export interface SwapPair {
  academicYearId: string;
  ok: boolean;
  proposal?: SwapProposal;
  refusals: SwapPairRefusal[];
  /** No swap to judge: a lesson on the tray or written from a förläggning, lessons that move as one, or stand at one start. */
  immovable?: "PARKED" | "PLACED" | "NOT_PLACED" | "SAME_UNIT" | "SAME_PLACE";
  immovableLessonId?: string;
  /** What the swap takes of the week that Generera would not be refused for: said before the swap is chosen, and it goes through. */
  warnings?: StaffingWarning[];
}

export interface SwapApplyResult {
  propagatedLessons: number;
  removedCalendarLessons: number;
  /** Of the removed rows, how many carried what the school had put on the day (a vikarie, a note, a room for the day, ...); absent from a gateway that does not say. */
  removedWithDayWork?: number;
  versionId: string;
  undo: SwapMove[];
  /** Låset vid en flytt (E4): the swap locked the lessons it moved that were not locked; the undo takes the lock off again. */
  lockedByMove?: true;
  lockedLessonIds?: string[];
  /**
   * Undantag med flit (E1b): a moved lesson that stood against a rule of the board on purpose lost the exemption, which is for the time it was given
   * for. `rules` are the names, comma-joined. Ångra moves the lesson back and does not bring the exemption back.
   */
  exemptionsEnded?: Array<{ lessonId: string; rules: string }>;
  /** A change of the person's own that takes a class's lunch break (LUNCH_BREAK_TAKEN, E7a/L1b), as the pair's preview said it. */
  warnings?: StaffingWarning[];
  /**
   * Att lägga in the same transaction (E5a, g514 L-7): the lesson a `lay` of the request made, or the parked lesson it moved back. The gateway's
   * `apply` answers it only for a request that carried a `lay`, which is the apply of a proposal that makes room for a brick or a parked lesson.
   */
  laid?: LayAnswer;
  /**
   * With `laid`: what the year's grundschema holds after the write (F1c). Its Ångra restores `versionId` with it as `expectedState`, since the same moves reversed would
   * land on the laid lesson; absent from a gateway from before it, and then no Ångra is offered.
   */
  after?: string;
}

/** The gateway's codes for a proposal it will not apply. */
export const SWAP_STALE = "SWAP_STALE";
export const SWAP_SPLITS_PARALLEL = "SWAP_SPLITS_PARALLEL";
export const SWAP_LOCKED = "SWAP_LOCKED";

/** "HH:MM" of minutes after midnight: the clock the apply is written in. */
export function clockOf(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

const slotBody = (slot: SwapSlot) => ({
  dayOfWeek: slot.dayOfWeek,
  startTime: clockOf(slot.startMinutes),
  endTime: clockOf(slot.endMinutes),
});

/**
 * The moves as the apply route takes them: clocks, not minutes. `alsoPicked` names the other lesson of a Byt plats (the person's own choice,
 * which may be locked); `forBrick` says the moves make room for a lesson that stands nowhere, so that no lesson of them is the picked one.
 */
export const applyBody = (
  lessonId: string | null,
  moves: readonly SwapMove[],
  versionName?: string,
  also: { alsoPicked?: readonly string[]; forBrick?: boolean; lay?: LayBody } = {},
) => ({
  ...(lessonId !== null ? { lessonId } : {}),
  // The room a move gives goes back as it came: a move without it keeps the room the lesson stands in, and the gateway refuses it where that is held.
  moves: moves.map((move) => ({
    lessonId: move.lessonId,
    from: slotBody(move.from),
    to: slotBody(move.to),
    ...(move.room ? { room: { from: move.room.from, to: move.room.to } } : {}),
  })),
  ...(versionName ? { versionName } : {}),
  ...(also.alsoPicked && also.alsoPicked.length > 0 ? { alsoPicked: [...also.alsoPicked] } : {}),
  ...(also.forBrick ? { forBrick: true } : {}),
  // The brick (or the lesson on the tray) the moves make room for, laid by the gateway in the same transaction, after the moves.
  ...(also.lay ? { lay: also.lay } : {}),
});

/**
 * What Gör plats asks: a lesson (or a brick, which is no lesson yet) at a day and clock. `otherRooms` (E5a, Annan ledig sal) lets a lesson that
 * moves take another room when its own is held; a page that asks for it sends the `room` of each move back to the apply (`applyBody` does).
 */
export interface MakeRoomAsk {
  lessonId?: string;
  brick?: Record<string, unknown>;
  limit?: number;
  makeRoom?: { dayOfWeek: number; startTime: string; depth?: number; otherRooms?: boolean; keepRoomless?: boolean };
}

/** What every list that shows where a lesson stands, or whether it is locked, reads from: out of date after an apply and after a hand-over of locks (E20). */
const LESSON_LISTS = ["masterLessons", "scheduleVersions", "calendarLessons", "teacherLessons", "dayLessons", "teacherAbsenceLessons", "lesson"] as const;

export function useSwaps() {
  const queryClient = useQueryClient();
  /** The lists are read again: after an apply, and after *Lämna de låsta till motorn*, which writes the locks and a version and moves nothing. */
  const refresh = () => {
    for (const key of LESSON_LISTS) void queryClient.invalidateQueries({ queryKey: [key] });
  };

  /*
   * A mutation, not a query, although nothing is written: the answer is about
   * the timetable as it stands when the schemaläggare asks, and as a query it
   * would be cached under a key and offered again after the timetable moved.
   */
  const suggest = useMutation({
    mutationFn: (body: MakeRoomAsk) => api.post<SwapSuggestion>("/api/v1/swaps/suggest", body),
  });

  /*
   * Byt plats: two marked lessons, each to take the other's start. Also a mutation and for the same reason: the answer is about the timetable
   * as it stands when the schemaläggare asks.
   */
  const pair = useMutation({
    mutationFn: (body: { lessonId: string; otherLessonId: string }) => api.post<SwapPair>("/api/v1/swaps/pair", body),
  });

  /*
   * Apply moves lessons in the template and the future calendar lessons made
   * from them, and takes a version first: every list that shows where a lesson
   * stands is out of date afterwards (as after the room optimisation).
   */
  const apply = useMutation({
    mutationFn: (body: ReturnType<typeof applyBody>) =>
      api.post<SwapApplyResult>("/api/v1/swaps/apply", body),
    onSuccess: refresh,
  });

  return { suggest, pair, apply, refresh };
}
