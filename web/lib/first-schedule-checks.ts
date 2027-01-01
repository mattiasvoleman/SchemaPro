/*
 * WHAT STANDS BEFORE A FIRST SCHEDULE (G1): which of Vad kom in's gaps matter to Lägg ett första schema, and which lessons of the tray no run can lay.
 *
 * No second check: the counts are Vad kom in's (src/intake) and the tray's (src/board-tray); this only says which of them speak of the run. No import at all, so that the
 * gateway's spec reads it beside the run's own rule (src/first-schedule/first-schedule.checks.contract.spec.ts).
 */

/** *stops*: the run has nothing to lay, or cannot lay what is meant. *lowers*: it lays, and the result is worse. null: not about this run, and Vad kom in says it. */
export type CheckWeight = "stops" | "lowers";

/** Every gap Vad kom in has (the test holds this to GAP_DEFINITIONS). */
export const CHECK_OF_GAP: Readonly<Record<string, CheckWeight | null>> = {
  NO_REQUIREMENTS: "stops",
  NO_ROOMS: "lowers",
  ROOM_TYPE_WITHOUT_ROOM: "lowers",
  FRAME_TIMES_MISSING: "lowers",
  LUNCH_OFF: "lowers",
  CLASSES_WITHOUT_POSTS: "lowers",
  CLASSES_WITHOUT_GRADE: "lowers",
  // The following year's alone, which this page does not read.
  EMPTY_CLASSES: null,
  PUPILS_WITHOUT_PLACE: null,
  PLANNED_CHANGES_REFUSED: null,
  TEACHING_GROUPS_WITHOUT_MEMBERS: "lowers",
  // Said from the tray, which counts the lessons themselves: a post of a share with no teacher is laid in part, and the post count cannot say which.
  UNSTAFFED_POSTS: null,
  NO_YEAR: null,
  NO_SUBJECTS: null,
  SUBJECTS_WITHOUT_POSTS: null,
  NO_ROOM_TYPES: null,
  NO_RASTS: null,
  NO_BREAKS: null,
  NO_SUPERVISION: null,
  NO_CLASSES: null,
  NO_TEACHERS: null,
  NO_STUDENTS: null,
  STUDENTS_WITHOUT_CLASS: null,
  TIMPLAN_MISSING: null,
  TIMPLAN_NOT_DECIDED: null,
  TEACHERS_WITHOUT_POST: null,
  POSTS_WITHOUT_SIGNATURE: null,
  ABSENCE_WATCH_OFF: null,
  ACK_OFF: null,
  VIEWER_OFF: null,
  SICK_REPORT_OFF: null,
  // Whose group a pupil is in changes no lesson a run lays.
  PUPILS_WITHOUT_HALF: null,
  PUPILS_OUTSIDE_PARALLEL_GROUPS: null,
};

/** The gaps that are the school's and not a läsår's: said of a year the intake did not read too (it reads the active one alone). */
export const SCHOOL_WIDE_CHECKS: ReadonlySet<string> = new Set(["NO_ROOMS", "LUNCH_OFF"]);

/** What this needs of a tray brick. */
export interface CheckedBrick {
  cannotPlace: "BLOCK" | "NO_TEACHER" | null;
  card?: number;
  teacherId: string | null;
}

export interface TrayCheck {
  /** Lessons no run lays because a part of a shared post has no teacher. The run's leftover says them with the reason NO_TEACHER. */
  sharedWithoutTeacher: number;
  /** Lessons of a parallel block the run cannot lay as a card: the reason BLOCK. */
  blockApart: number;
  /** Lessons that are laid, with no teacher: a post nobody leads. No teacher's clash is tried for them. */
  laidWithoutTeacher: number;
}

/** The gateway's `layableOf` (first-schedule.steps.ts) turned round: a block's card is laid whole; any other brick is left when `cannotPlace` says why. */
export function trayCheck(bricks: readonly CheckedBrick[]): TrayCheck {
  const check: TrayCheck = { sharedWithoutTeacher: 0, blockApart: 0, laidWithoutTeacher: 0 };
  for (const brick of bricks) {
    if (brick.card === undefined && brick.cannotPlace !== null) {
      if (brick.cannotPlace === "NO_TEACHER") check.sharedWithoutTeacher += 1;
      else check.blockApart += 1;
    } else if (brick.teacherId === null) {
      check.laidWithoutTeacher += 1;
    }
  }
  return check;
}
