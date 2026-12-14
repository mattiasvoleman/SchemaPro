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
 * The most lessons a selection holds and one request takes, by kind: the gateway's `MASS_EDIT_CAPS` (src/calendar/dto/mass-edit.dto.ts), held equal to it by mass-edit.contract.test.ts, which reads that
 * file. A lesson costs what its 43 published lessons cost, and the request is held to 13.5 s of the 15 it may hold the year: the statements it sends times 20 ms (17.2 ms is the measured round trip to the
 * production database, #569) plus 1.8 s of computing, so the budget is 585 statements. Measured in a heavy school (four classes, lessons Generera laid, a lunch rule, guardians to tell, a year wholly ahead; main with
 * #557, #558 and #560): a lesson costs 38 statements to move, 29 to change the room of (the undo), 33 to change the teacher of, and 37 to put back from the tray (the undo); with pupils named on the lesson, or a sibling school in the huvudman, or #576 and #568 in, 1 to 4 more, which the numbers allow for (mass-edit.dto.ts says how). Raised when E7a's way A is in main.
 */
export const MASS_EDIT_CAPS = { shift: 12, room: 16, teacher: 14, park: 14 } as const;
/** Byt lärare from a week takes fewer: each lesson is cut besides being changed (the gateway's MASS_EDIT_FROM_CAP). */
export const MASS_EDIT_FROM_CAP = 7;
/** Ta bort in one transaction takes as many as Parkera (the gateway's MASS_DELETE_CAP). */
export const MASS_DELETE_CAP = MASS_EDIT_CAPS.park;
/** The kinds that are judged and have a cap of lessons: Lås and Lås upp have units (`MASS_EDIT_MAX_LOCK_UNITS`). */
export type MassCappedKind = keyof typeof MASS_EDIT_CAPS;

/**
 * The most units a request holds that changes the lock and nothing else: the gateway's `MASS_EDIT_MAX_LOCK_UNITS` (mass-edit.dto.ts), held equal to it by the contract test. A lesson is
 * one unit and a lesson with an exemption on purpose two (`lockUnits`), for the undo of its unlock says the exemption again and asks the judge. Measured in the same heavy school: 22 statements for each
 * lesson locked (21 for the page's `propagate: false`), 15 for its undo and 32 for the undo of an unlock that ended an exemption; for lessons inside the class's lunch window 23.2 and 24.2 (the undo of an unlock) and 27 fixed: 23 units are 561 and 584 statements, and 25 are 607 and 632; with #576 and #568 in 23 unlocks are 606 and 22 are 580, under the budget of 585 (13.5 s at 20 ms).
 */
export const MASS_EDIT_MAX_LOCK_UNITS = 22;

/** The gateway's codes for a mass edit that cannot be written (src/calendar/mass-edit.service.ts). */
export const MASS_EDIT_HAS_CLASHES = "MASS_EDIT_HAS_CLASHES";
export const MASS_EDIT_TIMED_OUT = "MASS_EDIT_TIMED_OUT";
/** A write whose question no longer holds: a lesson the question said goes clashes now, and nothing was written (g553). */
export const MASS_EDIT_ANSWER_CHANGED = "MASS_EDIT_ANSWER_CHANGED";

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
  /** On the undo of a change from a week: the part is put together with this lesson again. */
  mergeInto?: string;
}

export type MassEditOnClash = "CANCEL" | "PARK" | "KEEP";

export interface MassEditBody {
  items: MassEditItem[];
  /** Byt lärare from a week (the Monday): each lesson is cut there and the change written on the part from it. */
  from?: string;
  onClash?: MassEditOnClash;
  dryRun?: boolean;
  versionName?: string;
  /** The lessons the question said clash: with PARK or KEEP a lesson that clashes now and is not among them is a lesson the question said goes, and nothing is written (g553). */
  expectedClashing?: string[];
  /** With PARK: the lessons the question said are set aside (`parkableIdsOf` the answer). A lesson that would be set aside now and is not among them is a lesson the question said stays: nothing is written (g563). */
  expectedParked?: string[];
}

export interface MassEditLesson {
  lessonId: string;
  status: "APPLIED" | "PARKED" | "REFUSED";
  /** What a lesson was refused for: MASTER_LESSON_REFUSED (a clash), LESSON_IS_PLACED, LESSON_CHANGED, BLOCK_CARD_STALE, NOT_A_BLOCK_CARD. */
  code?: string;
  /** The judge's sentence, as a PATCH of the lesson alone says it. */
  message?: string;
  reasons?: string[];
  /** The refusal's own params, which the catalogue's sentence of `code` is written from; a gateway older than the web sends none. */
  params?: Record<string, string | number>;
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
  /** Said when the request carried `expectedClashing`: the lessons of it that went this time, which the question said clash. */
  noLongerClashing?: string[];
  lessons: MassEditLesson[];
  /** The request that puts it back: sent as the items of a new one, with CANCEL. Empty for a question. */
  undo: MassEditItem[];
}

/** The lessons a PARK would set aside: the ones the judge refused for a clash, and neither a ring nor a card (the gateway's `parkable`). */
export const parkableIdsOf = (lessons: readonly MassEditLesson[]): string[] =>
  lessons.filter((lesson) => lesson.status === "REFUSED" && lesson.code === "MASTER_LESSON_REFUSED" && !lesson.ring && !lesson.card).map((lesson) => lesson.lessonId);
export const parkableOf = (lessons: readonly MassEditLesson[]): number => parkableIdsOf(lessons).length;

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

/** What the selection bar changes a selection in, together: the dialog's kinds. */
export type MassKind = "shift" | "room" | "teacher" | "park" | "lock" | "unlock";

/**
 * The kinds that are asked about before anything is written: a lesson's place, room or teacher can clash, and a lesson of a block that is set aside leaves the block, which the
 * question says (Parkera is asked as soon as the dialog opens: there is nothing to choose first). Locking takes nothing that another lesson holds, and says what it ends (an exemption) from the lessons.
 */
export const isAsked = (kind: MassKind): boolean => kind !== "lock" && kind !== "unlock";

/** The kind that asks the moment the dialog opens (it has nothing to choose before). */
export const asksAtOnce = (kind: MassKind): boolean => kind === "park";

/** The lessons a kind is written for: a lock goes to a card's whole block (the generation refuses a block locked in part), the others to the lessons that are marked. */
export const wholeBlock = (kind: MassKind): boolean => kind === "lock" || kind === "unlock";

export interface ChangePlan {
  /** What each lesson that is changed is changed to, in the order of the selection: only what differs, each saying what the page saw of it (`expected`). */
  items: MassEditItem[];
  /** The lessons that stand as asked already (the room is that room, the lock is on, the lesson is on the tray): left out of the request, and said. */
  same: MasterLesson[];
}

const changeOf = (lessons: readonly MasterLesson[], stands: (lesson: MasterLesson) => boolean, patchOf: (lesson: MasterLesson) => MassEditPatch): ChangePlan => {
  const plan: ChangePlan = { items: [], same: [] };
  for (const lesson of lessons) {
    if (stands(lesson)) {
      plan.same.push(lesson);
      continue;
    }
    const patch = patchOf(lesson);
    plan.items.push({ lessonId: lesson.id, patch: { ...patch, expected: seenOf(lesson, patch) } });
  }
  return plan;
};

/** Byt sal: every marked lesson that is not in that room is given it (`null`: no room). A lesson that is in it already is not sent. */
export const roomPlan = (lessons: readonly MasterLesson[], roomId: string | null): ChangePlan =>
  changeOf(lessons, (lesson) => lesson.roomId === roomId, () => ({ roomId }));

/** Byt lärare: every marked lesson that does not have that teacher is given them. The co-teacher is left as it is (the judge says when it is the same person). */
export const teacherPlan = (lessons: readonly MasterLesson[], teacherId: string): ChangePlan =>
  changeOf(lessons, (lesson) => lesson.teacherId === teacherId, () => ({ teacherId }));

/** Parkera: every marked lesson that is on the board is set aside. Nothing but the tray is said: where it stood, its room and its lock are what the undo puts back. */
export const parkPlan = (lessons: readonly MasterLesson[]): ChangePlan => changeOf(lessons, (lesson) => lesson.isParked, () => ({ isParked: true }));

/**
 * Lås and Lås upp: every marked lesson whose lock is not as asked. `propagate: false` as the bar's own one-by-one lock says it: a lock has nothing to tell the calendar. Only the lessons
 * this changes are sent, so that the undo takes off the locks it put on and no other (a lock a colleague has set stays, whoever's undo it is).
 */
export const lockPlan = (lessons: readonly MasterLesson[], locked: boolean): ChangePlan =>
  changeOf(lessons, (lesson) => lesson.isLocked === locked, () => ({ isLocked: locked, propagate: false }));

/**
 * What a request that changes the lock alone costs, in the gateway's units (mass-edit.dto.ts): a lesson is one and a lesson with an exemption on purpose two, since an unlock ends the
 * exemption and its undo says it again. A lock that is already as asked is not sent and costs nothing. Counted by the bar before it opens the dialog, over the card's whole block.
 */
export function lockUnits(lessons: readonly MasterLesson[], locked: boolean): number {
  return lessons.filter((lesson) => lesson.isLocked !== locked).reduce((sum, lesson) => sum + (!locked && (lesson.exemptFrom?.length ?? 0) > 0 ? 2 : 1), 0);
}

/** The lessons the gateway locked because it moved them (`lockedByMove`): the ones Lås upp of the toast takes the lock off, and no other. */
export const lockedByMoveOf = (answer: Pick<MassEditAnswer, "lessons">): string[] => answer.lessons.filter((lesson) => lesson.lockedByMove === true).map((lesson) => lesson.lessonId);

