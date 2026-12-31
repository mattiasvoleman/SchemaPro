/*
 * The answers of /api/v1/teacher-handovers as the web reads them. A copy of the gateway's types, held to them by src/teacher-handover/web-types.contract.spec.ts, which the
 * gateway's typecheck compiles: no import from "@/…" here, or that typecheck cannot read the file.
 */

export type HandoverMode = "DIRECT" | "DRAFT";
export type HandoverRecurrence = "ALL_WEEKS" | "ODD_WEEKS" | "EVEN_WEEKS";

export interface HandoverNoteView {
  code: string;
  params: Record<string, string | number>;
}

export interface HandoverPerson {
  id: string;
  firstName: string;
  lastName: string;
}

export interface HandoverFindingView {
  code: string;
  params: Record<string, string | number>;
  mode: "WARN" | "REFUSE";
}

export type HandoverRole = "LEAD" | "CO_TEACHER" | "SHARE";

export interface HandoverPostRow {
  requirementId: string;
  groupName: string;
  subjectName: string;
  lessonsPerWeek: number;
  minutesPerWeek: number;
  roles: HandoverRole[];
  successorRoles: HandoverRole[];
  placements: number;
  selected: boolean;
  status: "GOES" | "ENDED" | "ON_POST";
  findings: HandoverFindingView[];
}

export interface HandoverConflictView {
  kind: "LESSON" | "CHANGEOVER" | "UNAVAILABLE" | "SUPERVISION" | "DUTY" | "OTHER_SCHOOL" | "BOARD_DECISION" | "NOT_QUALIFIED" | "EXAM" | "ABSENT" | "BOOKED" | "NOT_DECLARED";
  label?: string;
  subjectName?: string;
  groupName?: string;
  areaName?: string;
  dayOfWeek?: number;
  startTime?: string;
  endTime?: string;
  recurrence?: HandoverRecurrence;
  startDate?: string | null;
  endDate?: string | null;
  params?: Record<string, string | number>;
  minutes?: number;
}

export interface HandoverLessonRow {
  lessonId: string;
  groupName: string;
  subjectName: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  recurrence: HandoverRecurrence;
  startDate: string | null;
  endDate: string | null;
  postless: boolean;
  roles: ("LEAD" | "CO_TEACHER")[];
  cut: "AT_WEEK" | "WHOLE" | null;
  cutFrom: string | null;
  isLocked: boolean;
  isPlaced: boolean;
  isParked: boolean;
  blockName: string | null;
  successorAlreadyOn: boolean;
  selected: boolean;
  status: "GOES" | "CLASH" | "ENDED" | "ON_POST";
  conflicts: HandoverConflictView[];
}

export interface HandoverDutyItem {
  dutyId: string;
  label: string;
  selected: boolean;
  action: "MOVE" | "SPLIT" | "ENDED";
  /** The duty's fixed weekly times, which the successor is given. An API older than this page says none of these, nor `blocked`, `adds` or `status` below. */
  times?: { dayOfWeek: number; startTime: string; endTime: string }[];
  conflicts: HandoverConflictView[];
}

export interface HandoverShiftItem {
  shiftId: string;
  areaName: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  selected: boolean;
  action: "MOVE" | "SPLIT" | "ENDED";
  /** The first pass that changes hands. */
  changesFrom: string | null;
  blocked?: "BOARD_DECISION" | "SUPERVISION" | null;
  conflicts: HandoverConflictView[];
}

export interface HandoverClassItem {
  groupId: string;
  groupName: string;
  selected: boolean;
  successorAlready: boolean;
  successorLapsed: boolean;
  blocked: "SUCCESSOR_NOT_CLASS_TEACHER" | "APPOINTER_CANNOT_RUN" | null;
  adds?: boolean;
  removes?: boolean;
  drafts: number;
}

export interface HandoverExamItem {
  examId: string;
  name: string;
  windowFrom: string;
  windowTo: string;
  date: string | null;
  selected: boolean;
  status?: "GOES" | "ENDED" | "LEFT";
  blocked: "SUCCESSOR_ALREADY" | "NOT_BOOKED" | "SUCCESSOR_BUSY" | "SUCCESSOR_CANNOT" | null;
  conflicts: HandoverConflictView[];
}

export interface HandoverBusyRowView {
  date: string;
  startTime: string;
  endTime: string;
  subjectName: string;
  groupName: string;
  conflicts: HandoverConflictView[];
}

export interface HandoverCalendarView {
  takenOver: number;
  becomesOrdinary: number;
  otherSubstitute: number;
  passed: number;
  passedWithAttendance: number;
  manual: number;
  leavingSubstitutes: number;
  cancelled: number;
  clashing: number;
  busy: number;
  staying: number;
  busyRows: HandoverBusyRowView[];
}

export interface HandoverFigure {
  minutes: number;
  target: number | null;
  status: "UNDER" | "OK" | "OVER" | "NO_TARGET";
}

export interface HandoverFigureSet {
  before: HandoverFigure;
  year: HandoverFigure;
  fromDate: HandoverFigure;
}

export interface HandoverLoadView {
  periodsHidden: boolean;
  successor: HandoverFigureSet;
  leaving: HandoverFigureSet;
  yearFindings: (HandoverFindingView & { requirementIds: string[] })[];
  fromDateFindings: (HandoverFindingView & { requirementIds: string[] })[];
}

/** Pröva's answer (POST /preview). */
export interface HandoverPreviewView {
  hash: string;
  academicYearId: string;
  fromDate: string;
  today: string;
  mode: HandoverMode;
  fromTeacher: HandoverPerson;
  toTeacher: HandoverPerson;
  canRun: boolean;
  summary: { posts: number; lessons: number; lessonsClashing: number; lessonsGoing: number; duties: number; shifts: number; classes: number; exams: number };
  notes: HandoverNoteView[];
  posts: HandoverPostRow[];
  lessons: HandoverLessonRow[];
  duties: HandoverDutyItem[];
  shifts: HandoverShiftItem[];
  classes: HandoverClassItem[];
  exams: HandoverExamItem[];
  calendar: HandoverCalendarView;
  load: HandoverLoadView;
}

export interface HandoverStaying {
  duties: number;
  shifts: number;
  classes: number;
  exams: number;
}

export interface HandoverLeftRow {
  kind: string;
  reason: string;
  subjectName: string | null;
  groupName: string | null;
  date: string | null;
  /** A lesson of the grundschema, or a pass: its weekday and start. */
  dayOfWeek: number | null;
  startTime: string | null;
  /** A thing of the last step, and what it is called: a duty's label, a pass's area, a class, an exam. */
  thing: "DUTY" | "SHIFT" | "CLASS" | "EXAM" | null;
  label: string | null;
  /** A förlagd lesson left with the leaving teacher for a reason Generera refuses it on: the year is refused while it stands. */
  generateRefused: boolean;
}

export type HandoverStatus = "PENDING" | "RUNNING" | "STOPPING" | "DONE" | "STOPPED" | "FAILED" | "UNDOING" | "UNDONE";

/** The year's latest run (GET /teacher-handovers). */
export interface HandoverRunData {
  id: string;
  academicYearId: string;
  status: HandoverStatus;
  undoing: boolean;
  fromTeacher: { id: string; name: string } | null;
  toTeacher: { id: string; name: string } | null;
  fromDate: string;
  total: number;
  done: number;
  written: { posts: number; lessons: number; rows: number; duties: number; shifts: number; classes: number; exams: number };
  /** The classes the successor was given while the leaving teacher is still their klasslärare: taken off by hand, from the date. */
  classesToLeave: string[];
  /** Which list `left` and `leftCount` are: what stays with the leaving teacher, or, once Ångra allt has begun, what could not be put back (it is with the successor). */
  leftList: "HANDOVER" | "UNDO";
  /** All of the list; `left` is its first rows, no more than the gateway lists. */
  leftCount: number;
  left: HandoverLeftRow[];
  /** Passes the run left with no teacher because a day's decision keeps the successor off them: they are in neither list, and the cover board shows them. */
  openCount: number;
  errorCode: string | null;
  error: string | null;
  errorParams: Record<string, string | number> | null;
  createdAt: string;
  finishedAt: string | null;
  undoneAt: string | null;
  versionId: string | null;
  canContinue: boolean;
  canUndo: boolean;
  /** Why `canUndo` is false although the run wrote something: a later handover has taken over what this one gave. */
  undoRefused: { code: string; params: Record<string, string | number>; message: string } | null;
  /** The instant Ångra allt stops being offered; null before the run has finished and once it is being put back. */
  undoUntil: string | null;
  /** Utkast, after Ångra allt: passes still to come have the successor in the calendar until the grundschema is published again. */
  calendarBehind: boolean;
  /** Utkast, nothing published since the run: passes still to come keep the leaving teacher until the grundschema is published. */
  awaitsPublication: boolean;
  mode: HandoverMode;
  publishedSince: HandoverMode | null;
  staying: HandoverStaying;
}

/** An earlier run of the year that something can still be done about. */
export type HandoverEarlierRun = Pick<
  HandoverRunData,
  "id" | "status" | "undoing" | "fromTeacher" | "toTeacher" | "fromDate" | "createdAt" | "canContinue" | "canUndo" | "undoRefused" | "undoUntil"
>;

/** GET /teacher-handovers: the run that goes or was worked on last, and the earlier ones. */
export interface HandoverReadData {
  run: HandoverRunData | null;
  earlier: HandoverEarlierRun[];
  earlierMore: boolean;
}

/** One change of teacher a post has had (GET /teacher-handovers/history). */
export interface HandoverChangeView {
  fromDate: string;
  from: string | null;
  to: string | null;
}

export interface HandoverUpcomingPost {
  groupName: string;
  subjectName: string;
  from: string;
}
