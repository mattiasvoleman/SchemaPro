/*
 * The cover board's wire shapes (src/cover), as the gateway answers them.
 *
 * Mirrored by hand, like lib/publication-types.ts: the gateway's types live in
 * a Nest build the web does not import. Each name says which gateway type it
 * copies, so a change there has one place to look here.
 *
 * NONE OF THESE CARRIES A REASON except `Absence.reasonId`, which the gateway
 * reads under RLS for the admin and the absent teacher only. The board, the
 * candidates, the proposal, the counter and the hours never name one.
 */

import type { BoardConfirmation, BoardRequest } from "@/lib/cover-request-types";

export type CoverStatus = "OPEN" | "COVERED" | "CANCELLED" | "HANDLED";
export type CoverDecisionKind = "SUBSTITUTE" | "CANCELLED" | "SUPERVISED_STUDY" | "CO_TEACHER";
export type CoverPersonKind = "STAFF" | "POOL";
export type PoolPreference = "PREFER" | "NEUTRAL" | "LAST_RESORT";
export type AbsencePhase = "PLANNED" | "ONGOING" | "ENDED" | "WITHDRAWN";
export type TeacherRole = "LEAD" | "ASSISTANT" | "SUBSTITUTE";

export interface AbsenceCounts {
  open: number;
  covered: number;
  cancelled: number;
  handled: number;
  passedOpen: number;
}

/** teacher-absences.service.ts AbsenceView. */
export interface Absence {
  id: string;
  userId: string;
  startsAt: string;
  endsAt: string;
  wholeDays: boolean;
  /** Admin and the absent teacher only (RLS); null = "ej angiven". */
  reasonId: string | null;
  status: "ACTIVE" | "WITHDRAWN";
  phase: AbsencePhase;
  selfReported: boolean;
  createdAt: string;
  counts: AbsenceCounts;
  /**
   * The absent teacher's rastvaktspass over the absence (Rastvakt i vardagen,
   * 20261210090000). Absent from a gateway before it.
   */
  passCounts?: PassSummary;
}

/** CreateAbsenceDto. Times absent = whole days. */
export interface AbsenceInput {
  userId: string;
  from: string;
  to: string;
  startTime?: string;
  endTime?: string;
  reasonId?: string | null;
}

/** UpdateAbsenceDto: no userId — an absence never changes person. */
export interface AbsencePatch {
  from?: string;
  to?: string;
  startTime?: string | null;
  endTime?: string | null;
  reasonId?: string | null;
  undoDecisionsOutside?: boolean;
}

/** cover-settings.service.ts ReasonView. */
export interface AbsenceReason {
  id: string;
  /** SICK, CHILD_CARE, WORK_TRAVEL, PROFESSIONAL_DEVELOPMENT, OTHER — or null for the school's own. */
  builtin: string | null;
  label: string | null;
  sortOrder: number;
  archived: boolean;
}

/** CoverSettingsView. */
export interface CoverSettings {
  poolPreference: PoolPreference;
  teacherSelfReport: boolean;
}

/** cover-board.ts BoardItem: one (absence, lesson) pair. */
export interface BoardItem {
  absenceId: string;
  absentTeacherId: string;
  absentRole: TeacherRole | null;
  lessonId: string;
  date: string;
  startsAt: string;
  endsAt: string;
  subjectId: string;
  studentGroupId: string;
  extraGroupIds: string[];
  roomId: string | null;
  lessonStatus: "SCHEDULED" | "CANCELLED" | "COMPLETED" | "RESCHEDULED";
  cancelCause: string | null;
  teachers: { teacherId: string; role: TeacherRole }[];
  substituteId: string | null;
  decision: CoverDecisionKind | null;
  decidedAt: string | null;
  status: CoverStatus;
  decisionStale: boolean;
  passed: boolean;
  outsideAbsence: boolean;
  /** The lesson's vikaries who are at another school of the huvudman then; absent when none is (and from an older gateway). */
  elsewhere?: AlsoElsewhere[];
}

/** cover-elsewhere.ts: who, and that school's name. Nothing of the time or why. */
export interface AlsoElsewhere {
  teacherId: string;
  schools: string;
}

/** cover.service.ts BoardResponse. */
export interface Board {
  from: string;
  to: string;
  items: BoardItem[];
  summary: AbsenceCounts;
  absences: { id: string; userId: string; startsAt: string; endsAt: string }[];
  /**
   * Lektionslogg: the lessons whose own teacher left the substitute a note,
   * that there is one and never what it says. Absent from a gateway before
   * 20261203090000.
   */
  notedLessonIds?: string[];
  /** The other school's timetable could not be read, so no row says that its vikarie is there too. */
  elsewhereUnread?: boolean;
  /**
   * Rastvakt i vardagen (20261210090000): the absent teachers' rastvaktspass
   * over the window and what has been decided about each. Absent from a
   * gateway before it.
   */
  supervision?: PassBoardItem[];
  supervisionSummary?: PassSummary;
  /**
   * Vikariefrågan (20270102091000): every request asking for a lesson in the
   * window, in any state, and the vikarie's taps on their passes. Absent from
   * a gateway before it.
   */
  requests?: BoardRequest[];
  confirmations?: BoardConfirmation[];
}

export type PassStatus = "OPEN" | "COVERED" | "HANDLED";
export type PassDecisionKind = "SUBSTITUTE" | "NO_COVER";

/** supervision-board.ts PassBoardItem: one (absence, pass on a date) pair. Never a reason or a note. */
export interface PassBoardItem {
  shiftId: string;
  date: string;
  absenceId: string;
  absentTeacherId: string;
  areaId: string;
  /** The area's name, read with the board. */
  areaName: string;
  startsAt: string;
  endsAt: string;
  decision: PassDecisionKind | null;
  decidedAt: string | null;
  substituteId: string | null;
  status: PassStatus;
  decisionStale: boolean;
  passed: boolean;
  outsideAbsence: boolean;
  /** False for a decision left on a day the pass no longer runs (a lov added since, its teacher deactivated): Ångra alone. */
  runs?: boolean;
  /** False for a decision whose absence is no longer ACTIVE (left by an older API): Ångra alone. */
  absenceActive?: boolean;
  /** The vikarie, where they are at another school then. */
  elsewhere?: AlsoElsewhere[];
}

/** supervision-board.ts PassSummary. */
export interface PassSummary {
  open: number;
  covered: number;
  handled: number;
  passedOpen: number;
}

/** supervision-cover.service.ts PassCandidate. */
export interface PassCandidate {
  userId: string;
  kind: CoverPersonKind;
  score: number;
  reasons: RankReason[];
  counter: { weekLessons: number; termLessons: number; weekPasses: number; termPasses: number };
}

export interface PassCandidates {
  shiftId: string;
  date: string;
  candidates: PassCandidate[];
  excluded: { userId: string; codes: CoverMessage[] }[];
}

/** PassDecisionDto, with the pass and the date of the route. */
export interface PassDecisionInput {
  shiftId: string;
  date: string;
  absenceId: string;
  kind: PassDecisionKind;
  substituteId?: string;
  expected: PassStatus;
}

export interface CoverMessage {
  code: string;
  params: Record<string, string | number>;
}

/** cover-rank.ts RankReason. */
export interface RankReason extends CoverMessage {
  points: number;
}

/** cover-suggestions.service.ts Candidate. */
export interface Candidate {
  userId: string;
  kind: CoverPersonKind;
  score: number;
  qualificationKind: "LEGITIMATION" | "BEHORIG" | "TILLATEN" | null;
  reasons: RankReason[];
  counter: { weekLessons: number; termLessons: number };
  load: { weekMinutes: number; targetMinutes: number | null };
}

export interface Candidates {
  lessonId: string;
  candidates: Candidate[];
  excluded: { userId: string; codes: CoverMessage[] }[];
}

/** day-proposal.ts DayProposal plus the controller's date and basis. */
export interface DayProposal {
  date: string;
  basis: string;
  items: { lessonId: string; absenceId: string; userId: string; score: number; reasons: RankReason[] }[];
  unassigned: { lessonId: string; absenceId: string; why: "NO_FEASIBLE_CANDIDATE" | "CONSUMED" }[];
}

/**
 * "Fördela veckan" (cover-suggestions.service.ts `weekProposal`): the day's proposal for each day from today to Sunday, each counting what the
 * days before it gave. Above `cap` open rows nothing is proposed.
 */
export interface WeekProposal {
  from: string;
  to: string;
  rows: number;
  cap: number;
  /** One fingerprint per day that was looked at, sent back with the apply. */
  basis: { date: string; basis: string }[];
  items: (DayProposal["items"][number] & { date: string })[];
  unassigned: (DayProposal["unassigned"][number] & { date: string })[];
  /** Rows with a question still out: left to whoever was asked. */
  asked: { date: string; lessonId: string; absenceId: string; userIds: string[] }[];
}

export interface DecisionInput {
  lessonId: string;
  absenceId: string;
  kind: CoverDecisionKind;
  substituteId?: string;
  expected: CoverStatus;
}

export interface BulkInput {
  action: "CANCELLED" | "SUPERVISED_STUDY" | "UNDO";
  items: { lessonId: string; absenceId: string; expected: CoverStatus }[];
}

/** Vikarie till markerade (cover-substitute.service.ts): at most so many rows at a time (the gateway's SUBSTITUTE_ROWS_MAX). */
export const SUBSTITUTE_ROWS_MAX = 60;

export interface SubstituteCandidate {
  userId: string;
  kind: CoverPersonKind;
  rows: number;
  clean: number;
  counter: { weekLessons: number; termLessons: number };
}

export interface SubstituteRow {
  lessonId: string;
  absenceId: string;
  take: boolean;
  verdict: "OK" | "WARNING" | "REFUSED" | "DECIDED" | "FOLLOWS";
  warnings: { code: string; params?: Record<string, string | number> | null; message?: string }[];
  /** The warnings with their values as one string; the write sends it back for a ticked row. */
  fingerprint: string;
  /** FOLLOWS: the absence of the row of the same lesson this one goes with. */
  follows: string | null;
  refusal: { code: string } | null;
  current: {
    status: CoverStatus;
    decision: CoverDecisionKind | null;
    substituteId: string | null;
    stale: boolean;
    asked: number;
  } | null;
}

export interface SubstitutePreview {
  basis: string;
  rows: SubstituteRow[] | null;
  candidates: SubstituteCandidate[] | null;
  outOfReach: number;
}

export interface SubstitutePreviewInput {
  substituteId?: string;
  items: { lessonId: string; absenceId: string; take?: boolean; approved?: string[] }[];
}

export interface SubstituteApplyInput {
  substituteId: string;
  basis: string;
  items: { lessonId: string; absenceId: string; take: boolean; fingerprint: string }[];
}

/** cover-reports.service.ts CounterView. */
export interface CounterRow {
  userId: string;
  kind: CoverPersonKind;
  weekLessons: number;
  weekMinutes: number;
  termLessons: number;
  termMinutes: number;
  heldTermMinutes: number;
}

/** HoursRow: a held cover, Fas 3's DELIVERED SUBSTITUTE row. */
export interface HoursRow {
  lessonId: string;
  userId: string;
  kind: CoverPersonKind;
  date: string;
  startsAt: string;
  endsAt: string;
  minutes: number;
  subjectId: string;
  studentGroupId: string;
  roomId: string | null;
}

export interface Hours {
  from: string;
  to: string;
  rows: HoursRow[];
  summary: { userId: string; kind: CoverPersonKind; lessons: number; minutes: number }[];
  planned: { userId: string; lessons: number; minutes: number }[];
  /** Held covers credited to a substitute who was away themself: left out of `rows`, to check. */
  toCheck: HoursRow[];
}

/** AvailabilityView: a window a pool member can work, dated or weekly. */
export interface PoolWindow {
  id: string;
  userId: string;
  date: string | null;
  dayOfWeek: number | null;
  startTime: string;
  endTime: string;
}

export interface PoolWindowInput {
  userId?: string;
  date?: string;
  dayOfWeek?: number;
  startTime: string;
  endTime: string;
}
