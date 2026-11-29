import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { seenOf } from "@/lib/lesson-expected";
import type { ExemptRule } from "@/lib/exemptions";
import type { MasterLesson, StaffingWarning } from "@/lib/types";

/*
 * FLERA PÅ EN GÅNG (E5b): the web's half of POST /api/v1/master-lessons/bulk (src/calendar/mass-edit.*).
 *
 * The page computes what each marked lesson is changed to (the gateway knows the order, the savepoints, the version, the notices and the undo, and
 * holds no rule of "move" or "change room"), asks the question first (`dryRun`: the same code, rolled back) and says the two numbers ("20 går, 2
 * krockar") before anything is written. What it answers `undo` is the request that puts it back, sent as the items of the next.
 *
 * Data and helpers only, no component: the dialog is its own chunk (components/schedule/mass-edit-dialog.tsx), and the page never loads this.
 */

/**
 * The most lessons a selection holds and one request takes: the gateway's `MASS_EDIT_MAX_ITEMS` (src/calendar/dto/mass-edit.dto.ts), held equal to it by
 * mass-edit.contract.test.ts, which reads that file. The year's lock is held 15 s at most and a lesson costs 35 to 70 statements, so what fits depends on the
 * round trip to the database, which is not measured in production: 20 until it is (g544, g545).
 */
export const MASS_EDIT_MAX = 20;

/** The gateway's codes for a mass edit that cannot be written (src/calendar/mass-edit.service.ts). */
export const MASS_EDIT_HAS_CLASHES = "MASS_EDIT_HAS_CLASHES";
export const MASS_EDIT_TIMED_OUT = "MASS_EDIT_TIMED_OUT";

/**
 * The sentence the gateway ends the message of a lesson in a ring with (`MASS_EDIT_RING_SENTENCE`, src/calendar/mass-edit.service.ts), held equal to it by
 * mass-edit.contract.test.ts. The dialog says a ring once, in its own words, and takes this off each lesson's message to do it.
 */
export const MASS_EDIT_RING_SENTENCE =
  "Lektionerna väntar på varandra: var och en tar något som en annan av dem har. En ring går inte som en ändring i taget. Byt plats (för tider) eller Parkering i två steg (för lärare och salar) gör det.";

/** What the page saw of a lesson, for the fields a patch sets (lib/lesson-expected.ts): a lesson somebody has changed since is refused as LESSON_CHANGED. */
type Expected = Record<string, unknown>;

/** What one lesson is changed to: the fields of a hand edit that a selection is changed in together (MassEditPatchDto). */
export interface MassEditPatch {
  dayOfWeek?: number;
  startTime?: string;
  endTime?: string;
  roomId?: string | null;
  teacherId?: string | null;
  coTeacherId?: string | null;
  isLocked?: boolean;
  isParked?: boolean;
  propagate?: boolean;
  exempt?: ExemptRule[];
  expected?: Expected;
}

/** What the undo of a block card's move says besides the lessons' patches (MassEditCardDto): taken from the answer and sent back as it is. */
export interface MassEditCard {
  follow?: string[];
  leave?: Array<{ id: string; isGenerated: boolean }>;
  unlock?: string[];
}

export interface MassEditItem {
  lessonId: string;
  patch: MassEditPatch;
  card?: MassEditCard;
}

export type MassEditOnClash = "CANCEL" | "PARK";

export interface MassEditBody {
  items: MassEditItem[];
  onClash?: MassEditOnClash;
  dryRun?: boolean;
  versionName?: string;
}

export interface MassEditLesson {
  lessonId: string;
  status: "APPLIED" | "PARKED" | "REFUSED";
  /** What a lesson was refused for: MASTER_LESSON_REFUSED (a clash), LESSON_IS_PLACED, LESSON_CHANGED, BLOCK_CARD_STALE, NOT_A_BLOCK_CARD. */
  code?: string;
  /** The judge's sentence, as a PATCH of the lesson alone says it. */
  message?: string;
  reasons?: string[];
  /** What a PATCH of the lesson alone says beside the saved lesson: the staffing policy, the ämnesfördelning, a block split, an exemption ended. */
  warnings?: StaffingWarning[];
  lockedByMove?: true;
  /** A card's move locks the lessons of the block (the ones it moved and the other cards of the block): on the card's first lesson. Said before the write, as the question knows it (g553). */
  lockedLessonIds?: string[];
  /** The block on the same times that a card's move takes along (a term split): on the card's first lesson. */
  followedLessonIds?: string[];
  /** The lesson waits for a lesson that waits for it: no order lets one of them through, and PARK does not set it aside. */
  ring?: true;
  /** The lesson was moved as a part of a block's card, which PARK does not set aside. */
  card?: true;
}

export interface MassEditAnswer {
  dryRun: boolean;
  onClash: MassEditOnClash;
  versionId: string | null;
  going: number;
  clashing: number;
  /** A dry run parks nobody and says 0: what a PARK would set aside is `parkableOf` the lessons. */
  parked: number;
  /** How many people (pupils and guardians) were told, once each. */
  told: number;
  lessons: MassEditLesson[];
  /** The request that puts it back: sent as the items of a new one, with CANCEL. Empty for a question. */
  undo: MassEditItem[];
}

/** The lessons a PARK would set aside: the ones the judge refused for a clash, and neither a ring nor a card (the gateway's `parkable`). */
export function parkableOf(lessons: readonly MassEditLesson[]): number {
  return lessons.filter((lesson) => lesson.status === "REFUSED" && lesson.code === "MASTER_LESSON_REFUSED" && !lesson.ring && !lesson.card).length;
}

/** The lessons that cannot go, in the order of the request. */
export const refusedOf = (answer: MassEditAnswer): MassEditLesson[] => answer.lessons.filter((lesson) => lesson.status === "REFUSED");

/** The keys a write invalidates: every list that shows where a lesson stands (as after a swap's apply). */
const WRITE_KEYS = ["masterLessons", "scheduleVersions", "calendarLessons", "teacherLessons", "dayLessons", "teacherAbsenceLessons", "lesson"] as const;

/**
 * A write that got no answer (the network fell, a proxy gave up, the gateway failed): whether the change was written is not known, for the gateway may have gone on to commit after
 * the answer was lost. A refusal (a 4xx) is an answer that says nothing was written, and a question writes nothing whatever happens to it (g553). Status 0 is what api.ts gives a request
 * that never got an answer.
 */
export const outcomeUnknown = (error: unknown): boolean => error instanceof ApiError && (error.status === 0 || error.status >= 500);

export function useMassEdit() {
  const queryClient = useQueryClient();
  /*
   * A mutation and not a query, although a dry run writes nothing: the answer is about the timetable as it stands when it is asked, and a query would cache it
   * under a key and offer it again after the timetable moved.
   */
  return useMutation({
    mutationFn: (body: MassEditBody) => api.post<MassEditAnswer>("/api/v1/master-lessons/bulk", body),
    onError: (error, body) => {
      // The lists that show where a lesson stands are read again, so that what is on the page is what the gateway holds, whichever way it went.
      if (body.dryRun !== true && outcomeUnknown(error)) for (const key of WRITE_KEYS) void queryClient.invalidateQueries({ queryKey: [key] });
    },
    onSuccess: (answer) => {
      // No version was kept: a question writes nothing that stays, and a write that changed no lesson (everything refused) wrote nothing either.
      if (answer.versionId === null) return;
      for (const key of WRITE_KEYS) void queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
}

/** "HH:MM" of minutes after midnight. */
export const clockOf = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

const minutesOf = (time: string): number => {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return hours * 60 + minutes;
};

/** The same shift for every marked lesson: whole days (negative is earlier in the week) and minutes (negative is earlier in the day). */
export interface Shift {
  days: number;
  minutes: number;
}

export interface ShiftPlan {
  /** What each lesson that can be shifted is changed to, in the order of the selection. */
  items: MassEditItem[];
  /** The lessons the shift takes out of the week (before Monday, past the last day the school has lessons on) or out of the day (before 00:00, to 24:00 or later). */
  outside: MasterLesson[];
}

/**
 * Flytta: the patches of a shift, computed here (the gateway holds no rule of "move"). Only what changes is sent (a shift of minutes alone leaves the day out), and
 * `expected` is what the page saw of those fields, so that a lesson a colleague has moved since is refused and not written over. `lastDay` is the last day of the
 * school's week (5, or 7 when it has lessons at the weekend). A lesson the shift takes out of the week or the day is `outside` and is not sent: the dialog says so and
 * does not ask until the shift is another.
 */
export function shiftPlan(lessons: readonly MasterLesson[], shift: Shift, lastDay = 5): ShiftPlan {
  const items: MassEditItem[] = [];
  const outside: MasterLesson[] = [];
  for (const lesson of lessons) {
    const day = lesson.dayOfWeek + shift.days;
    const start = minutesOf(lesson.startTime) + shift.minutes;
    const end = minutesOf(lesson.endTime) + shift.minutes;
    if (day < 1 || day > lastDay || start < 0 || end > 24 * 60 - 1) {
      outside.push(lesson);
      continue;
    }
    const patch: MassEditPatch = {
      ...(shift.days !== 0 ? { dayOfWeek: day } : {}),
      ...(shift.minutes !== 0 ? { startTime: clockOf(start), endTime: clockOf(end) } : {}),
    };
    items.push({ lessonId: lesson.id, patch: { ...patch, expected: seenOf(lesson, patch) } });
  }
  return { items, outside };
}

/** Whether a shift moves anything (a request of lessons changed to nothing is a 400). */
export const isShift = (shift: Shift): boolean => shift.days !== 0 || shift.minutes !== 0;
