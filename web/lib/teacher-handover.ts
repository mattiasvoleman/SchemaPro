import { api } from "@/lib/api";
import type {
  HandoverChangeView,
  HandoverPreviewView,
  HandoverReadData,
  HandoverRunData,
  HandoverStaying,
  HandoverUpcomingPost,
} from "@/lib/teacher-handover-types";

/*
 * The calls behind "Överlämna" (/admin/staffing/handover), and what the page decides from the answers. The gateway does every write and every check; here is only what
 * is asked and how a choice is sent.
 */

export const POLL_MS = 3000;

export const handoverKey = (yearId: string) => ["teacher-handover", yearId] as const;
export const upcomingKey = (yearId: string) => ["teacher-handover-upcoming", yearId] as const;

const base = "/api/v1/teacher-handovers";

/**
 * What Pröva and Starta are asked with. Posts and lessons without a post: absent = all of them (a lesson without one goes when every post does), a list = those. The same for
 * duties, rota passes, exams and klasslärarskap, except that no klasslärarskap is chosen by itself for a date ahead.
 */
export interface HandoverChoice {
  academicYearId: string;
  fromTeacherId: string;
  toTeacherId: string;
  fromDate: string;
  requirementIds?: string[];
  lessonIds?: string[];
  dutyIds?: string[];
  supervisionShiftIds?: string[];
  classGroupIds?: string[];
  examIds?: string[];
}

/** The web and the gateway are deployed apart: a gateway that does not send the earlier runs yet has none to list. */
export const fetchHandoverRead = (yearId: string): Promise<HandoverReadData> =>
  api
    .get<Partial<HandoverReadData> & { run: HandoverRunData | null }>(`${base}?academicYearId=${encodeURIComponent(yearId)}`)
    .then((answer) => ({ run: answer.run, earlier: answer.earlier ?? [], earlierMore: answer.earlierMore ?? false }));
export const fetchUpcoming = (yearId: string): Promise<HandoverUpcomingPost[]> =>
  api.get<{ posts: HandoverUpcomingPost[] }>(`${base}/upcoming?academicYearId=${encodeURIComponent(yearId)}`).then((answer) => answer.posts);
export const fetchHandoverChanges = (requirementId: string): Promise<HandoverChangeView[]> =>
  api.get<{ changes: HandoverChangeView[] }>(`${base}/history?requirementId=${encodeURIComponent(requirementId)}`).then((answer) => answer.changes ?? []);
export const previewHandover = (choice: HandoverChoice): Promise<HandoverPreviewView> => api.post(`${base}/preview`, choice);
export const startHandover = (choice: HandoverChoice, hash: string): Promise<{ runId: string; staying: HandoverStaying }> => api.post(base, { ...choice, hash });
export const stopHandover = (runId: string): Promise<void> => api.post(`${base}/${runId}/stop`);
export const continueHandover = (runId: string): Promise<{ runId: string }> => api.post(`${base}/${runId}/continue`);
export const undoHandover = (runId: string): Promise<{ runId: string }> => api.post(`${base}/${runId}/undo`);

export const isActive = (run: Pick<HandoverRunData, "status">): boolean =>
  run.status === "PENDING" || run.status === "RUNNING" || run.status === "STOPPING" || run.status === "UNDOING";

/** What the run has changed, for the pages that must be read again: it moves as the run writes and when it is taken back. */
export const writtenMark = (run: HandoverRunData | null): string =>
  run === null ? "" : [run.id, run.status, run.done, ...Object.values(run.written)].join(":");

/** The queries a run that writes leaves stale, each a prefix (the rest of a key is the year or the teacher). */
export const HANDOVER_WRITES = [
  ["requirements"],
  ["requirementShares"],
  ["masterLessons"],
  ["calendarLessons"],
  ["staffingLoad"],
  ["staffingUnstaffed"],
  ["staffingSuggestions"],
  ["requirementPlacements"],
  ["scheduleVersions"],
  ["publicationTimeline"],
  ["publicationState"],
  ["publicationPreview"],
  ["dayLessons"],
  ["teacherLessons"],
  ["teacherAbsenceLessons"],
  ["coverBoard"],
  ["teacher-handover-upcoming"],
  ["teacher-handover-history"],
  ["teacherDuties"],
  ["supervisionRota"],
  ["supervisionWeek"],
  ["classTeacher"],
  ["classTeacherAdmin"],
  ["exams"],
] as const;

/** The reasons a thing left by a run has a sentence for; anything else is said as OTHER. */
export const LEFT_REASONS = [
  "POST_GONE",
  "NOT_THE_LEAVING_TEACHER",
  "ON_POST",
  "ENDED",
  "LESSON_GONE",
  "POST_LEFT",
  "LESSON",
  "CHANGEOVER",
  "UNAVAILABLE",
  "SUPERVISION",
  "DUTY",
  "OTHER_SCHOOL",
  "BOARD_DECISION",
  "LEAVING_BUSY",
  "CLASS_WOULD_HAVE_NONE",
  "ABSENT",
  "BOOKED",
  "NOT_DECLARED",
  "NOT_QUALIFIED",
  "EXAM",
  "SUCCESSOR_BUSY",
  "POST_CHANGED",
  "ROW_CHANGED",
  "LESSON_CHANGED",
  "HALVES_DIFFER",
  "PLACEMENT_KEPT_AWAY",
  "HELD",
  "SUCCESSOR_NOT_CLASS_TEACHER",
  "APPOINTER_CANNOT_RUN",
  "SUCCESSOR_ALREADY",
  "NOT_BOOKED",
  "SUCCESSOR_CANNOT",
  "CANNOT_APPOINT",
] as const;
export type LeftReason = (typeof LEFT_REASONS)[number] | "OTHER";
export const leftReason = (reason: string): LeftReason => ((LEFT_REASONS as readonly string[]).includes(reason) ? (reason as LeftReason) : "OTHER");

/** The notes Pröva has a sentence for. A code the web does not know is not shown: the gateway is the one that adds them, and the contract spec names them. */
export const NOTE_CODES = [
  "DATE_BEFORE_YEAR",
  "DATE_IN_PAST",
  "PLANNED_LOAD_WHOLE_YEAR",
  "CUT_LESSONS_KEPT",
  "PLACED_LESSONS",
  "PLACED_LESSON_REFUSES_GENERATE",
  "BLOCK_LESSONS",
  "PARKED_LESSONS",
  "SUCCESSOR_ALREADY_ON",
  "MANUAL_ROWS",
  "LEAVING_SUBSTITUTES",
  "LEAVING_ABSENCES",
  "DRAFT_ROWS_FOLLOW_PUBLISH",
  "DRAFT_BUSY_ROWS_FOLLOW_PUBLISH",
  "DIRECT_ASK",
  "SHARED_LESSONS",
  "TRAVEL_TIME_SHORT",
  "LESSON_ON_PLACEMENT",
  "PLACEMENTS_CLASH",
  "SUCCESSOR_ABSENT",
  "REFUSED_ON_WHOLE_YEAR",
  "LUNCH_BREAK_TAKEN",
  "POST_KEPT_SHARED",
  "CLASSES_KEPT",
  "ONE_NOTICE_PER_PERSON",
] as const;

/** The day before a 'YYYY-MM-DD'. */
export const dayBefore = (day: string): string => new Date(Date.parse(`${day}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);

/** The kinds that go beside the posts and lessons, in the order they are said. */
export const REST_KINDS = ["duties", "shifts", "classes", "exams"] as const;
export type RestKind = (typeof REST_KINDS)[number];

/** "1 uppdrag, 2 rastvaktspass och 1 prov"; empty when there is nothing of them. */
export const restList = (preview: Pick<HandoverPreviewView, "summary">, locale: string, say: (kind: RestKind, count: number) => string): string =>
  new Intl.ListFormat(locale === "en" ? "en-GB" : "sv-SE").format(REST_KINDS.filter((kind) => preview.summary[kind] > 0).map((kind) => say(kind, preview.summary[kind])));

/** A weekday's name in the middle of a sentence: Swedish writes it small, English keeps the capital. */
export const weekdayInSentence = (day: string, locale: string): string => (locale === "en" ? day : day.toLocaleLowerCase("sv-SE"));

/** "4 jan. 14:05": when the run was started, or until when it can be undone. */
export const startedInstant = (instant: string, locale: string): string =>
  new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(instant));
