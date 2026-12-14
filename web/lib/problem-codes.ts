import type { ProblemLookup } from "@/lib/api-error-text";

/**
 * The codes of the gateway's problems that have a sentence in the web's own catalogue, `common.codes.<CODE>`, and the `params` each
 * sentence is written from.
 *
 * The gateway words a refusal in the language its thrower wrote, mostly Swedish and a few in English, and sends it as `detail` beside
 * a machine-readable `code` and flat `params` (src/common/filters/http-exception.filter.ts). A Swedish reader got the thrower's
 * sentence and an English reader got the same one. For a code listed here the reader gets the catalogue's sentence in their own
 * language instead (lib/api-error-text.ts); a code that is not listed, or whose params did not arrive, still shows `detail`.
 *
 * It is a list and not a lookup in the catalogue because apiErrorText asks its translator for keys and never for `has`: the page
 * tests replace next-intl with a stub that only echoes (web-page-tests-mock-next-intl), and a `has` there would answer for every
 * code or for none. The sentences themselves are server data and cost no bundle; this table is the only part that ships, so it
 * holds names and nothing else. lib/problem-codes.test.ts holds it equal to the catalogue, key for key and argument for argument.
 *
 * A code a page words itself (its own catalogue, through engineMessage) is that page's: the page asks first, and this is the last
 * resort of the pages that fall back to apiErrorText.
 *
 * A name that ends in `?` is one the sentence takes only for some of the cases it stands for. MASTER_LESSON_REFUSED says one of nine
 * reasons, and the gateway sends the other lesson's class, subject, day and time for a clash and nothing of them for a lunch or a ramtid:
 * the sentence selects on the reason, and each branch takes what its reason sends. A name left out is passed as "" (a `select` falls to its
 * `other`, a branch that is not chosen never reads its names), and only the names without a `?` must arrive for the sentence to be said.
 */
export const PROBLEM_CODES: Readonly<Record<string, readonly string[]>> = {
  ABSENCE_ONLY_REPORTER: [],
  ABSENCE_REPORT_NOT_FOUND: [],
  ABSENCE_STATS_TOO_SLOW: [],
  ABSENCE_WATCH_LIMIT_NOT_FOUND: [],
  ACADEMIC_YEAR_ENDS_TOO_LATE: ["name", "date"],
  ACADEMIC_YEAR_NOT_FOUND: [],
  ACADEMIC_YEAR_STARTS_TOO_EARLY: ["name", "date"],
  ACADEMIC_YEAR_STRANDS_ROWS: ["requirements", "breaks", "duties", "periods", "shifts", "start", "end"],
  ACCESS_DENIED: [],
  ACK_NOT_A_GUARDIAN: [],
  ACTION_NOT_FOUND: [],
  ACTION_NOT_PERMITTED: [],
  ACTIVITY_NOT_FOUND: [],
  ACTIVITY_OWNED_BY_EXAM: [],
  ACTIVITY_OWNS_BATCH: [],
  ANALYSIS_RANGE: [],
  API_KEY_INVALID: [],
  API_KEY_LACKS_SCOPE: [],
  API_KEY_MISSING: [],
  ATTENDANCE_NOT_ON_ROSTER: [],
  ATTENDANCE_NOT_YOUR_LESSON: [],
  ATTENDANCE_REGISTER_BUSY: [],
  AUTH_TOKEN_INVALID: [],
  BEST_EFFORT_NO_REFRESH: [],
  BLOCK_CARD_STALE: [],
  BLOCK_NAME_INVALID: ["max"],
  BLOCK_NOT_FOUND: [],
  BLOCK_PLACEMENT_TWO_ROOMS: ["row"],
  BLOCK_POSTS_OTHER_YEAR: ["names"],
  BLOCK_POSTS_UNKNOWN: ["count"],
  BLOCK_SPLIT_CHANGED: [],
  BLOCK_SPLIT_TIMED_OUT: ["seconds"],
  BLOCK_SPLIT_TOO_BIG: ["count", "cap"],
  BLOCK_SPLIT_WEEKS_DIFFER: [],
  BOARD_FILL_GENERATE_RUNNING: [],
  BOARD_FILL_TOO_MANY_MOVED: ["max"],
  BOARD_RELEASE_GENERATE_RUNNING: [],
  BOOKING_ALREADY_DECIDED: [],
  BOOKING_ONLY_BOOKER: [],
  CALENDAR_LESSON_COMPLETED: [],
  CALENDAR_LESSON_NOT_CANCELLED: [],
  CALENDAR_LESSON_NOT_SCHEDULED: [],
  CANCELLATION_NOT_FOUND: [],
  CAREER_SHARES_ABOVE_WHOLE: ["first", "lecturer"],
  CHANGE_LESSON_CANNOT_MOVE: [],
  CHANGE_LESSON_CHANGED: [],
  CHANGE_LESSON_GONE: [],
  CHANGE_TIME_TAKEN: [],
  CLASS_ALREADY_SPLIT: [],
  CLASS_BOOK_RANGE: [],
  CLASS_HAS_HALVES: [],
  CLASS_HAS_ONE_HALF: [],
  CLOCK_OFF_GRID: ["which", "slot", "example", "next"],
  CLOCK_OUT_OF_DAY: ["field"],
  CLOCK_WHOLE_MINUTES: ["which", "slot"],
  CONSTRAINT_RESOURCE_MISMATCH: ["resourceType"],
  COVERAGE_PLANNED_ADMIN_ONLY: [],
  COVER_AVAILABILITY_NOT_FOUND: [],
  COVER_POOL_MEMBER_NOT_FOUND: [],
  COVER_REASON_NOT_FOUND: [],
  DATABASE_BUSY: [],
  DATE_INVALID: ["value", "kind"],
  DATE_OUTSIDE_ACADEMIC_YEAR: ["field", "start", "end"],
  DATE_RANGE_ORDER: [],
  DIRECT_REACH_UNANSWERED: ["validFrom", "validTo"],
  DRAFT_RANGE_OUTSIDE: [],
  DUTIES_OWN_ONLY: [],
  DUTY_DATE_OUTSIDE_YEAR: ["field", "value", "start", "end"],
  DUTY_SLOTS_OVERLAP: ["row", "day", "start", "end", "otherStart", "otherEnd"],
  DUTY_TIMES_REVERSED: ["field", "start", "end"],
  DUTY_TIME_OFF_GRID: ["field", "value", "slot", "below", "above"],
  EMPLOYMENT_FROM_OUTSIDE_YEAR: ["value", "start", "end"],
  EMPLOYMENT_NOT_FOUND: [],
  EMPLOYMENT_PERIOD_NOT_FOUND: [],
  EMPLOYMENT_PERIOD_NO_MONDAY: ["from", "to"],
  EMPLOYMENT_PERIOD_OVERLAP: [],
  EMPLOYMENT_TO_OUTSIDE_YEAR: ["value", "start", "end"],
  ENGINE_UNAVAILABLE: [],
  EXAM_BUSY: [],
  EXAM_CAPS: [],
  EXAM_GROUPS: [],
  EXAM_NOT_FOUND: [],
  EXAM_NOT_PLANNED: [],
  EXAM_NO_REPLACEMENT_SUBJECT: [],
  EXAM_NO_ROOMS: [],
  EXAM_ROOM: [],
  EXAM_TOO_MANY: ["limit"],
  EXAM_WINDOW: ["reason"],
  EXEMPT_NEEDS_LOCK: [],
  EXEMPT_NOT_FOR_PLACED: [],
  EXEMPT_NOT_FOR_TRAY: [],
  EXTERNAL_BOOKINGS_REGISTERED: ["date"],
  EXTERNAL_BOOKING_ALREADY_CANCELLED: [],
  EXTERNAL_BOOKING_DAY_ALREADY_CANCELLED: [],
  EXTERNAL_BOOKING_DAY_NOT_FOUND: [],
  EXTERNAL_BOOKING_IS_RUNNING: [],
  EXTERNAL_BOOKING_NOT_FOUND: [],
  FAMILY_NOT_GUARDIAN: [],
  FAMILY_ROLE_CANNOT_REPORT: [],
  FAMILY_STUDENT_ONLY_SELF: [],
  FIELD_WHOLE_MINUTES: ["field"],
  FRAME_TIME_NOT_FOUND: [],
  GRADES_REVERSED: ["min", "max"],
  GUARDIAN_LINK_NOT_FOUND: [],
  HALF_CO_TEACHER_IS_TEACHER: ["post", "row"],
  HALF_IN_OTHER_YEAR: [],
  HALF_LINK_IS_FIXED: [],
  HALF_MEMBER_IN_OTHER_HALF: [],
  HALF_MEMBER_NOT_IN_CLASS: [],
  HALF_NOT_A_TEACHING_GROUP: [],
  HALF_OF_NOT_A_CLASS: [],
  HUVUDMAN_KEEPS_AN_ADMIN: [],
  HUVUDMAN_KEY_NOT_FOUND: [],
  HUVUDMAN_MEMBER_EXISTS: [],
  HUVUDMAN_MEMBER_NOT_FOUND: [],
  HUVUDMAN_NO_SCHOOL: [],
  IMPORT_ENCODING_UNSUPPORTED: [],
  IMPORT_FILE_COUNT: [],
  IMPORT_FILE_TOO_LARGE: [],
  IMPORT_HAS_REFUSALS: [],
  IMPORT_NUL_CHARACTER: ["rows", "last", "count", "more", "source"],
  IMPORT_PERSONAL_NUMBER: ["rows", "last", "count", "more", "source"],
  IMPORT_TIMPLAN_TOO_LARGE: ["name", "after", "max"],
  IMPORT_UNTIS_NO_GPU001: [],
  INVITATIONS_NOT_CONFIGURED: [],
  INVITATION_EMAIL_FAILED: [],
  LANGUAGE_BLOCK_HAS_OTHER_LESSONS: [],
  LANGUAGE_BLOCK_IN_OTHER_GRADE: [],
  LANGUAGE_GRADE_OTHER_PLAN: ["row", "grade"],
  LANGUAGE_GROUP_NOT_TEACHING: ["row"],
  LANGUAGE_GROUP_TAKEN: ["row", "group", "subject", "grade"],
  LANGUAGE_NOT_M2: ["row", "subject"],
  LANGUAGE_WITHOUT_TIME: ["row", "subject", "grade"],
  LAST_DECIDER: [],
  LEAVE_REQUEST_NOT_FOUND: [],
  LESSON_CHANGED: [],
  LESSON_DATE_FORM: [],
  LESSON_IS_PLACED: [],
  LESSON_LENGTHS_MISMATCH: [],
  LESSON_LENGTHS_TOO_MANY_KINDS: [],
  LESSON_LENGTH_OFF_GRID: ["minutes", "slot", "below", "above"],
  LESSON_LOG_NOT_YOURS: [],
  LESSON_LOG_RANGE: [],
  LESSON_LOG_TOO_LONG: ["field", "max"],
  LESSON_LOG_TOPIC_ONE_LINE: [],
  LESSON_NOT_FOUND: [],
  LOAD_HORIZON_UNKNOWN: ["value"],
  LOAD_PERIOD_OUTSIDE_YEAR: ["start", "end"],
  LOCAL_TIMPLAN_NAME_TAKEN: ["known", "name"],
  LOCAL_TIMPLAN_NOT_FOUND: [],
  LUNCH_CLOCK_OUT_OF_DAY: ["which"],
  LUNCH_LENGTH_OFF_GRID: ["slot"],
  LUNCH_SERVING_NOT_FOUND: [],
  LUNCH_SITTING_NOT_FOUND: [],
  LUNCH_WINDOW_TOO_SHORT: ["width", "lunch"],
  MASS_EDIT_ANSWER_CHANGED: ["going", "clashing", "names"],
  MASS_EDIT_LESSON_GONE: [],
  MASS_EDIT_TIMED_OUT: ["seconds"],
  MASS_EDIT_TOO_MANY: ["max"],
  MASS_LOCK_TOO_LARGE: ["lessons", "units", "max"],
  MASTER_LESSON_REFUSED: ["reason", "schools?", "resource?", "pupilTime?", "className?", "subjectName?", "day?", "start?", "end?", "noBreak?", "onMeal?", "minutes?", "withMinutes?", "windowStart?", "windowEnd?", "dated?", "periodFrom?", "periodTo?", "periodMany?", "merged?", "cut?", "also?"],
  MERGE_GAP: [],
  MERGE_OVERLAP: [],
  MERGE_RECURRENCE: [],
  NATIONAL_CODE_UNKNOWN: ["value"],
  NATIONAL_TIMPLAN_NOT_FOUND: [],
  NOTIFICATION_TYPE_NOT_OFFERED: [],
  NOTIFICATION_TYPE_REQUIRED: [],
  NOT_A_BLOCK_CARD: [],
  NOT_A_CLASS: [],
  NOT_THE_CLASS_HALVES: [],
  NO_MASTER_TIMETABLE: [],
  NO_SCHOOL_ON_ACCOUNT: [],
  NO_USER_ON_ACCOUNT: [],
  OPTIMIZATION_JOB_NOT_FOUND: [],
  OVERRIDE_LANGUAGE_BLOCK: [],
  OVERRIDE_TWICE: ["row"],
  OVERRIDE_WITHOUT_POST: ["count"],
  OWN_DISTRIBUTION_REQUIRED: [],
  PERIOD_ENDS_BEFORE_START: ["to", "from"],
  PERSON_HAS_STAFF_ROWS: ["role", "employments", "qualifications", "duties", "shifts", "where"],
  PERSON_NOT_FOUND: [],
  PERSON_RECORDED_TIMPLAN_DECISION: ["what", "plans", "names"],
  PRINT_BAD_DATE: [],
  PRINT_TEACHERS_UNNAMED: [],
  PUBLIC_LINK_NOT_FOUND: [],
  PUBLIC_SCHEDULE_NOT_FOUND: [],
  PUPIL_IN_TWO_HALVES: [],
  PUPIL_NOT_IN_CLASS: [],
  PUSH_DISABLED: [],
  PUSH_TOKEN_BUSY: [],
  QUALIFICATION_ENDS_BEFORE_START: ["row", "to", "from"],
  QUALIFICATION_GRADES_REVERSED: ["row", "min", "max"],
  QUALIFICATION_SUBJECT_TWICE: ["row", "first"],
  RANGE_TOO_LONG: ["max"],
  RAST_NOT_FOUND: [],
  READ_TIMED_OUT: [],
  REDUCTION_ABOVE_EMPLOYMENT: ["reduction", "employment"],
  REGULATED_HOURS_ABOVE_ANNUAL: ["regulated", "annual"],
  REPLACED_TEACHER_NOT_ON_LESSON: [],
  REQUEST_NOT_VALID: [],
  REQUIREMENT_HAS_PERIOD: [],
  REQUIREMENT_IN_A_BLOCK: [],
  RESOURCE_BOOKING_NOT_FOUND: [],
  RESOURCE_QUANTITY_HELD: ["held"],
  RESOURCE_QUANTITY_SHORT: ["quantity"],
  RESOURCE_QUANTITY_USED: [],
  RESOURCE_TYPE_IN_USE: ["count"],
  RESTORE_ALREADY_BACK: [],
  RESTORE_CHANGED_SINCE: [],
  RESTORE_CHECK_TOO_MANY: ["lessons", "max"],
  RESTORE_REFERENCE_GONE: [],
  RESTORE_SLOT_TAKEN: [],
  RESTORE_VERSION_GONE: [],
  RESTORE_VERSION_OUTDATED: [],
  ROOM_BOOKED_AT_TIME: [],
  ROOM_CLASH: [],
  ROOM_HAS_PLACEMENTS: ["shown", "more", "count"],
  ROOM_HELD_BY_BOOKING: [],
  ROOM_IS_LET_OUT: [],
  ROOM_LENT_TO_OTHER_SCHOOL: [],
  ROOM_LOAN_LOCAL_ROOM_IS_ANOTHER: [],
  ROOM_LOCK_GRADES: ["names", "from", "to"],
  ROOM_MOVE_LESSON_HELD: ["state"],
  ROOM_MOVE_LESSON_OUTSIDE_YEAR: [],
  ROOM_MOVE_LESSON_TWICE: [],
  ROOM_MOVE_SAME_ROOM: [],
  ROOM_NOT_FOUND: [],
  ROOM_RULE_NOT_FOUND: [],
  ROOM_SOLE_LOCK: ["subjects", "known"],
  ROOM_TAKEN_BY_LESSON: [],
  ROOM_TYPE_IN_USE: ["rooms", "subjects"],
  ROOM_TYPE_NOT_FOUND: [],
  ROOM_USED_BY_LESSON: [],
  ROSTERS_STAFF_ONLY: [],
  SCHEDULE_BUSY: ["by"],
  SCHEDULE_VERSION_NOT_FOUND: [],
  SCHOOL_CONTEXT_MISSING: [],
  SCHOOL_EXPORT_NOT_FOUND: [],
  SCHOOL_ID_INVALID: [],
  SCHOOL_PART_NAME_TAKEN: [],
  SCHOOL_PART_SPAN_INVALID: [],
  SCHOOL_PART_TEXT_INVALID: [],
  SCHOOL_UNIT_NAME_EMPTY: [],
  SCOPE_ABOVE_EDGE: ["edge"],
  SCOPE_DAY_IN_FUTURE: ["today"],
  SCOPE_DAY_OUTSIDE_YEAR: ["from", "to"],
  SHARE_MINUTES_REQUIRED: ["row"],
  SHIFT_DATE_OUTSIDE_YEAR: ["field", "value", "start", "end"],
  SHIFT_ENDS_BEFORE_START: ["end", "start"],
  SHIFT_NO_SUCH_WEEKDAY: ["day", "from", "to"],
  SIGNATURE_TAKEN: ["signature"],
  SPAN_OUTSIDE_VERSION: ["from", "to", "version", "first", "last"],
  SPLIT_NOTHING_FROM: [],
  SPRING_START_OUTSIDE_YEAR: [],
  STAFFING_REQUIREMENT_OUTSIDE_YEAR: [],
  STAFFING_REQUIREMENT_TWICE: [],
  STAFFING_TEACHER_NOT_STAFF: [],
  STAFFING_TEACHER_NULL_OUTSIDE_UNDO: [],
  STAFFING_TEACHER_UNCHANGED: [],
  STAFF_RECORD_NEEDS_TEACHER: ["what"],
  STUDENTS_NOT_ACTIVE: ["count"],
  STUDENT_GROUP_HAS_ENROLMENT_HISTORY: [],
  STUDENT_GROUP_NOT_FOUND: [],
  STUDENT_NOT_FOUND: [],
  SUBJECT_ACCESS_PERSON_NOT_FOUND: [],
  SUBJECT_EXPORT_TOO_LARGE: [],
  SUBJECT_NOT_FOUND: [],
  SUBJECT_QUALIFICATION_IS_INHERITED: [],
  SUBJECT_QUALIFICATION_IS_ITSELF: [],
  SUBJECT_QUALIFICATION_SOURCE_INHERITS: [],
  SUBJECT_QUALIFICATION_SOURCE_NOT_FOUND: [],
  SUBSTITUTE_NOTE_NOT_YOURS: [],
  SUBSTITUTE_NOT_ACTIVE_TEACHER: [],
  SUGGESTIONS_RUNNING: [],
  SUGGESTION_RUN_NOT_FOUND: [],
  SWAP_BREAKS_BOARD_RULE: ["rule?"],
  TEACHER_ABSENCE_NOT_FOUND: [],
  TEACHER_DUTY_BLOCK_IS_THE_ADMINS: [],
  TEACHER_DUTY_BLOCK_MISMATCH: [],
  TEACHER_NOT_FOUND: [],
  TEACHER_WORK_RULES_OWN_ONLY: [],
  TEACHING_BLOCK_NAME_TAKEN: [],
  TEACHING_POST_NOT_FOUND: [],
  TEMPLATE_DUPLICATE_FIELD: ["field"],
  TEMPLATE_DUPLICATE_KEY: [],
  TEMPLATE_FIELDS_CONFLICT: ["a", "b"],
  TEMPLATE_LABEL_INVALID: [],
  TEMPLATE_NAME_INVALID: ["max"],
  TEMPLATE_PERSONAL_NUMBER: [],
  TEMPLATE_TOO_LARGE: [],
  TEMPLATE_UNKNOWN_FIELD: ["field"],
  TERM_PERIODS_MISSING: [],
  TERM_SUBJECTS_SAME: [],
  TERM_TEACHER_TWICE: [],
  TIME_INVALID: ["value"],
  TIME_ORDER: [],
  TIMPLAN_CREDIT_GROUP_OF_ANOTHER_YEAR: ["groupName", "yearName"],
  TIMPLAN_CREDIT_SCOPE: [],
  TIMPLAN_ENTRY_TWICE: ["row", "grade", "first"],
  TIMPLAN_GRADE_TWICE: ["row", "grade", "first"],
  TIMPLAN_IN_USE: [],
  TIMPLAN_IS_DRAFT: [],
  TIMPLAN_VERSION_NUMBERING_CHANGED: [],
  TIMPLAN_VERSION_OTHER_SCHOOL_FORM: ["version", "ofForm", "planForm"],
  TOO_MANY_REQUESTS: ["seconds"],
  TRANSACTION_TIMED_OUT: [],
  UNKNOWN_FORMAT: [],
  USER_LEFT_ON_BEFORE_RETURN: ["returned"],
  USER_LEFT_ON_BEFORE_START: ["added"],
  USER_LEFT_ON_IN_THE_FUTURE: [],
  USER_LEFT_ON_NEEDS_INACTIVE: [],
  VALID_TO_BEFORE_FROM: ["to", "from"],
  VERSION_NAME_INVALID: [],
  VERSION_SNAPSHOT_INVALID: [],
  WORK_RULE_DAY_IS_PLANNED: [],
};

/** The reasons of a refused hand edit that common.codes.MASTER_LESSON_REFUSED has words for (src/calendar/lesson-judge.ts LessonRefusalReason). */
const REFUSAL_REASONS: ReadonlySet<string> = new Set(["SCHOOL_DAY", "TEACHER", "ROOM", "GROUP", "PUPILS", "AVAILABILITY", "CHANGEOVER", "FRAME", "LUNCH", "GRADE_RULE", "OTHER_SCHOOL"]);
/** What holds the grundschema when a write gives up waiting, as common.codes.SCHEDULE_BUSY has words for it (src/optimization/regeneration-lock.ts ScheduleBusyBy). */
const SCHEDULE_BUSY_BY: ReadonlySet<string> = new Set(["RUN", "LESSON", "EDIT"]);
/** Why an exam's window is refused, as common.codes.EXAM_WINDOW has words for it (src/exams/exam-errors.ts ExamWindowReason). */
const EXAM_WINDOW_REASONS: ReadonlySet<string> = new Set(["DATE", "YEAR", "LENGTH", "INSIDE_YEAR", "FIXED", "START", "LIMITS"]);
/** The ones whose sentence names the other lesson, by class, subject, day and time. */
const NAMES_THE_OTHER_LESSON: ReadonlySet<string> = new Set(["TEACHER", "ROOM", "GROUP", "PUPILS", "CHANGEOVER"]);

/**
 * The sentence for a coded problem, or undefined when there is none to give: the code is not listed, or the sentence takes an
 * argument the gateway did not send (or sent as something other than a string or a number). The translator is only asked for a
 * sentence it can fill, so a missing argument never reaches it and the reader never sees its fallback ("common.codes.X").
 */
export function problemCodeText(error: Error, code: string, t: ProblemLookup): string | undefined {
  const params = (error as Error & { params?: unknown }).params;
  const sentence = problemSentence(code, params, t);
  // A refusal of several lessons at once (a swap's apply, a block's card) says which of them it is about in `requirement` ("Kemi för 8B"):
  // the sentence names only the OTHER lesson, and with no lesson of its own before it would not say which of the moved ones clashes. A calendar of lov
  // refuses one row of its list in `breakName`, the lov's own name, for the same reason: the sentence says what is wrong and not which of the sixty it is.
  const named = typeof params === "object" && params !== null ? (params as Record<string, unknown>) : undefined;
  const member = code === "MASTER_LESSON_REFUSED" ? named?.["requirement"] : named?.["breakName"];
  return sentence !== undefined && typeof member === "string" ? `${member}: ${sentence}` : sentence;
}

/**
 * The same from the code and the params themselves, for a sentence that is not an error's: the reasons the judge's read answers with
 * (POST /master-lessons/judge) are the refusal's own `params`, and are said in the sentence the refusal of a save is.
 */
export function problemSentence(code: string, sent: unknown, t: ProblemLookup): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(PROBLEM_CODES, code)) return undefined;
  const values: Record<string, string | number> = {};
  for (const declared of PROBLEM_CODES[code]) {
    const optional = declared.endsWith("?");
    const name = optional ? declared.slice(0, -1) : declared;
    const value = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>)[name] : undefined;
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) values[name] = value;
    else if (optional) values[name] = "";
    else return undefined;
  }
  // A sentence that chooses on its reason says only the reasons it knows, and the clash of a lesson names the other lesson: a reason this
  // web has no words for (a newer gateway's), or a clash that came without the lesson it is with, falls to the gateway's own sentence
  // and not to the sentence's `other` ("Klassen har redan  med , dag  –.").
  if (code === "MASTER_LESSON_REFUSED") {
    const reason = values["reason"];
    if (typeof reason !== "string" || !REFUSAL_REASONS.has(reason)) return undefined;
    // The day's edge (resource DAY) is the lesson's own margins: there is no other lesson to name.
    if (NAMES_THE_OTHER_LESSON.has(reason) && values["className"] === "" && values["resource"] !== "DAY") return undefined;
    if (reason === "OTHER_SCHOOL" && values["schools"] === "") return undefined;
    // "behöver  minuter" without the minutes is not a sentence.
    if (reason === "CHANGEOVER" && values["minutes"] === "") return undefined;
  }
  // Likewise what holds the grundschema: a value this web has no words for (a newer gateway's) is the gateway's own sentence, which says what it says.
  if (code === "SCHEDULE_BUSY" && !SCHEDULE_BUSY_BY.has(String(values["by"]))) return undefined;
  // And why an exam's window is refused: a reason this web has no words for is the gateway's own sentence, which names the field.
  if (code === "EXAM_WINDOW" && !EXAM_WINDOW_REASONS.has(String(values["reason"]))) return undefined;
  return t(`codes.${code}`, PROBLEM_CODES[code].length > 0 ? values : undefined);
}
