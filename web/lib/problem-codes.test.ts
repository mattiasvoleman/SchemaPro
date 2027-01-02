import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { apiErrorText, type ProblemLookup } from "@/lib/api-error-text";
import { PROBLEM_CODES } from "@/lib/problem-codes";

/** An ApiError as api.ts builds one, as a shape: api-error-text.ts does not import the class. */
function apiError(status: number, message: string, code?: string, params?: Record<string, unknown>): Error {
  return Object.assign(new Error(message), { name: "ApiError", status, code, params });
}

// The real catalogues, through the real translator.
const swedish = createTranslator({ locale: "sv", messages: sv, namespace: "common" }) as unknown as ProblemLookup;
const english = createTranslator({ locale: "en", messages: en, namespace: "common" }) as unknown as ProblemLookup;
const sentencesOf = (messages: typeof sv): Record<string, string> => messages.common.codes;

/**
 * What each thrower sends beside its code, as the gateway's filter passes it on (flat names, short strings and numbers): read off the
 * throw sites in src/, the ones that send any. A code that is not here sends none. Some of the values are not used by the sentence
 * (the sentence says no more than the thrower knew in every case it stands for), and they are here all the same: an argument the
 * sentence does not take must change nothing.
 */
const SENT: Record<string, Record<string, string | number>> = {
  ABSENCE_REPORT_TOO_LONG: { max: 5 },
  ACADEMIC_YEAR_ENDS_TOO_LATE: { name: "2027/28", date: "2027-08-16" },
  ACADEMIC_YEAR_STARTS_TOO_EARLY: { name: "2025/26", date: "2026-06-12" },
  ACADEMIC_YEAR_STRANDS_ROWS: { requirements: 3, breaks: 1, duties: 0, periods: 0, shifts: 2, start: "2026-08-17", end: "2027-06-11" },
  ADDRESS_REQUIRED: { role: "TEACHER" },
  ADULT_DATE_OUT_OF_RANGE: { earliest: "2021-01-01", latest: "2045-01-01" },
  BLOCK_NAME_INVALID: { max: 80 },
  BLOCK_PLACEMENT_TWO_ROOMS: { row: 2 },
  BLOCK_POSTS_OTHER_YEAR: { names: "Kemi 8B" },
  BLOCK_POSTS_UNKNOWN: { count: 2 },
  BOARD_FILL_TIMED_OUT: { lessons: 20, seconds: 30 },
  BOARD_FILL_TOO_MANY: { asked: 200, max: 160, kind: "BRICKS" },
  CAREER_SHARES_ABOVE_WHOLE: { first: 60, lecturer: 50 },
  CLOCK_OFF_GRID: { which: "LUNCH_START", slot: 5, example: "11:00", next: "11:05" },
  CLOCK_OUT_OF_DAY: { field: "startTime" },
  CLOCK_WHOLE_MINUTES: { which: "LUNCH_END", slot: 5 },
  COMING_DATE_OUTSIDE_YEAR: { start: "2026-08-17", end: "2027-06-11" },
  COMING_DATE_PAST: { today: "2026-10-21" },
  COMING_DETAILS_TOO_LONG: { max: 1000 },
  COMING_TITLE_INVALID: { max: 120 },
  CONSTRAINT_RESOURCE_MISMATCH: { resourceType: "ROOM" },
  DATE_INVALID: { value: "2026-13-01", kind: "NO_SUCH_DATE" },
  DATE_OUTSIDE_ACADEMIC_YEAR: { field: "startDate", start: "2026-08-17", end: "2027-06-11" },
  DUTY_DATE_OUTSIDE_YEAR: { field: "validFrom", value: "2025-08-01", start: "2026-08-17", end: "2027-06-11" },
  DUTY_SLOTS_OVERLAP: { row: 2, day: 1, start: "13:00", end: "14:00", otherStart: "12:30", otherEnd: "13:30" },
  DUTY_TIMES_REVERSED: { field: "slots[0]", start: "14:00", end: "13:00" },
  DUTY_TIME_OFF_GRID: { field: "slots[0].startTime", value: "13:02", slot: 5, below: "13:00", above: "13:05" },
  EMPLOYMENT_FROM_OUTSIDE_YEAR: { value: "2025-08-01", start: "2026-08-17", end: "2027-06-11" },
  EMPLOYMENT_PERIOD_NO_MONDAY: { from: "2026-12-05", to: "2026-12-06" },
  EMPLOYMENT_TO_OUTSIDE_YEAR: { value: "2027-07-01", start: "2026-08-17", end: "2027-06-11" },
  FIELD_WHOLE_MINUTES: { field: "startTime" },
  GRADES_REVERSED: { min: 9, max: 7 },
  HALF_CO_TEACHER_IS_TEACHER: { post: "Slöjd 7A", row: 1 },
  HALF_HAS_SUBJECT: { taken: "7A:1 (Slöjd)", count: 1 },
  IMPORT_NO_ROW_FITS_THE_YEAR: { read: 12, unreadable: 0 },
  IMPORT_NUL_CHARACTER: { rows: "3", last: "", count: 1, more: 0, source: "FILE" },
  IMPORT_PERIODS_UNREADABLE: { line: 3, text: "2;08:00" },
  IMPORT_PERSONAL_NUMBER: { rows: "3", last: "5", count: 2, more: 0, source: "FILE" },
  IMPORT_TIMPLAN_TOO_LARGE: { name: "Grundskolan 2026", after: 510, max: 500 },
  IMPORT_UNREADABLE: { format: "ASC_XML" },
  IMPORT_XLSX_UNREADABLE: { reason: "TOO_BIG", rows: 20000, columns: 64, chars: 32767 },
  LANGUAGE_GRADE_OTHER_PLAN: { row: 2, grade: 8 },
  LANGUAGE_GROUP_NOT_TEACHING: { row: 3 },
  LESSON_LOG_DUE_BEFORE_LESSON: { date: "2026-10-21" },
  LANGUAGE_GROUP_TAKEN: { row: 2, group: "Spanska 7", subject: "Tyska", grade: 7 },
  LANGUAGE_NOT_M2: { row: 1, subject: "Matematik" },
  LANGUAGE_WITHOUT_TIME: { row: 1, subject: "Spanska", grade: 6 },
  LESSON_LENGTH_OFF_GRID: { minutes: 52, slot: 5, below: 50, above: 55 },
  LOAD_HORIZON_UNKNOWN: { value: "yearly" },
  LOAD_PERIOD_OUTSIDE_YEAR: { start: "2026-08-17", end: "2027-06-11" },
  LOCAL_TIMPLAN_NAME_TAKEN: { known: "YES", name: "Grundskolan 2026" },
  LUNCH_CLOCK_OUT_OF_DAY: { which: "LUNCH_START" },
  LUNCH_LENGTH_OFF_GRID: { slot: 5 },
  LUNCH_WINDOW_TOO_SHORT: { width: 30, lunch: 45 },
  MASS_LOCK_TOO_LARGE: { lessons: 600, units: 900, max: 800 },
  MERGE_NOT_THE_SAME: { field: "ROOM", second: "TEACHER", more: 0, fields: "sal, lärare" },
  NATIONAL_CODE_UNKNOWN: { value: "XX" },
  OVERRIDE_TWICE: { row: 4 },
  OVERRIDE_WITHOUT_POST: { count: 2 },
  PERIOD_ENDS_BEFORE_START: { to: "2026-09-01", from: "2026-10-01" },
  PERSON_HAS_GUARDIAN_LINKS: { links: 2 },
  PERSON_HAS_STAFF_ROWS: { role: "STUDENT", employments: 1, qualifications: 2, duties: 0, shifts: 0, where: "PEOPLE" },
  PERSON_RECORDED_TIMPLAN_DECISION: { what: "DECISION", plans: "ONE", names: '"Grundskolan 2024"' },
  QUALIFICATION_ENDS_BEFORE_START: { row: 2, to: "2026-01-01", from: "2026-08-01" },
  QUALIFICATION_GRADES_REVERSED: { row: 1, min: 9, max: 7 },
  QUALIFICATION_SUBJECT_TWICE: { row: 2, first: 1 },
  RANGE_TOO_LONG: { max: 7 },
  REDUCTION_ABOVE_EMPLOYMENT: { reduction: 60, employment: 50 },
  REGULATED_HOURS_ABOVE_ANNUAL: { regulated: 1800, annual: 1767 },
  RESOURCE_IS_LET_OUT: { series: 2 },
  RESOURCE_QUANTITY_HELD: { held: 3 },
  RESOURCE_QUANTITY_SHORT: { quantity: 2 },
  RESOURCE_TYPE_IN_USE: { count: 2 },
  ROOM_HAS_PLACEMENTS: { shown: "Kemi 8B", more: 0, count: 1 },
  ROOM_LOCK_GRADES: { names: "Kemisal", from: 4, to: 6 },
  ROOM_MOVE_LESSON_HELD: { state: "LOCKED" },
  ROOM_SOLE_LOCK: { subjects: "Kemi", known: "YES" },
  ROOM_TYPE_IN_USE: { rooms: 2, subjects: 1 },
  SCHOOL_PART_OVERLAPS: { named: "YES", name: "Lågstadiet", span: "1–3" },
  SCOPE_ABOVE_EDGE: { edge: 504 },
  SCOPE_DAY_IN_FUTURE: { today: "2026-12-13" },
  SCOPE_DAY_OUTSIDE_YEAR: { from: "2025-08-17", to: "2027-06-11" },
  SHARE_MINUTES_REQUIRED: { row: 1 },
  SHIFT_DATE_OUTSIDE_YEAR: { field: "validTo", value: "2027-07-01", start: "2026-08-17", end: "2027-06-11" },
  SHIFT_ENDS_BEFORE_START: { end: "10:00", start: "10:15" },
  SHIFT_NO_SUCH_WEEKDAY: { day: 3, from: "2026-08-18", to: "2026-08-18" },
  SIGNATURE_TAKEN: { signature: "ABC" },
  SPAN_OUTSIDE_VERSION: { from: 10, to: 11, version: "GR-2022", first: 1, last: 9 },
  SPLIT_BLOCK: { block: "Språkval 7" },
  STAFF_RECORD_NEEDS_TEACHER: { what: "EMPLOYMENT" },
  STUDENTS_NOT_ACTIVE: { count: 1 },
  TEACHER_HANDOVER_DATE_AFTER_YEAR: { end: "2027-06-11" },
  TEACHER_HANDOVER_LATER_HANDOVER: { group: "7A", subject: "Matematik", date: "2027-01-11" },
  TEACHER_HANDOVER_TAKEN_OVER_LATER: { posts: "7A Matematik" },
  TERM_ADJUSTED_POST_INVALID: { kind: "NOT_THE_CLASS", className: "9A", subjects: "Slöjd" },
  TIME_INVALID: { value: "25:99" },
  TIMPLAN_ENTRY_TWICE: { row: 3, grade: 7, first: 1 },
  TIMPLAN_GRADE_TWICE: { row: 2, grade: 7, first: 1 },
  TIMPLAN_VERSION_OTHER_SCHOOL_FORM: { version: "SP-2022", ofForm: "SPECIALSKOLA", planForm: "GRUNDSKOLA" },
  VALID_TO_BEFORE_FROM: { to: "2026-09-01", from: "2026-10-01" },
  ACTIVITY_OWNS_BATCH: { activityId: "0d4c0e1e-6a53-4d37-9d06-0a6a1c9d7e11" },
  BLOCK_SPLIT_TIMED_OUT: { seconds: 15 },
  BLOCK_SPLIT_TOO_BIG: { count: 10, cap: 5 },
  BOARD_FILL_TOO_MANY_MOVED: { max: 30 },
  CLASS_BOOK_RANGE: { max: 92 },
  DIRECT_REACH_UNANSWERED: { validFrom: "2026-08-01", validTo: "2027-06-11" },
  EXAM_ROOM: { capacity: 30 },
  EXAM_TOO_MANY: { limit: 50 },
  EXTERNAL_BOOKINGS_REGISTERED: { date: "2026-12-04" },
  LESSON_LOG_RANGE: { max: 42 },
  LESSON_LOG_TOO_LONG: { field: "topic", max: 200 },
  MASS_EDIT_ANSWER_CHANGED: { going: 1, clashing: 2, names: "Svenska 7B" },
  MASS_EDIT_TIMED_OUT: { seconds: 15 },
  MASS_EDIT_TOO_MANY: { max: 100 },
  RESTORE_CHECK_TOO_MANY: { lessons: 3100, max: 2500 },
  STUDENT_GROUP_HAS_ENROLMENT_HISTORY: { year: "2026/27" },
  SUBJECT_QUALIFICATION_IS_INHERITED: { subjectId: "7b1f", inheritorId: "8c2e" },
  SUBJECT_QUALIFICATION_IS_ITSELF: { subjectId: "7b1f" },
  SUBJECT_QUALIFICATION_SOURCE_INHERITS: { subjectId: "7b1f", sourceId: "9d3a" },
  TEMPLATE_DUPLICATE_FIELD: { field: "email" },
  TEMPLATE_DUPLICATE_KEY: { index: 3 },
  TEMPLATE_FIELDS_CONFLICT: { a: "firstName", b: "fullName" },
  TEMPLATE_LABEL_INVALID: { index: 2 },
  TEMPLATE_NAME_INVALID: { max: 80 },
  TEMPLATE_PERSONAL_NUMBER: { index: 1 },
  TEMPLATE_TOO_LARGE: { maxPlacements: 120, maxBytes: 40000 },
  TEMPLATE_UNKNOWN_FIELD: { field: "shoeSize", kind: "STUDENTS" },
  TIMPLAN_CREDIT_GROUP_OF_ANOTHER_YEAR: { groupName: "7A", yearName: "2026/27" },
  TIMPLAN_CREDIT_SCOPE: { fields: "minGradeLevel, maxGradeLevel" },
  TOO_MANY_REQUESTS: { seconds: 30 },
  USER_LEFT_ON_BEFORE_RETURN: { returned: "2026-08-17" },
  USER_LEFT_ON_BEFORE_START: { added: "2026-01-12" },
};

/** The gateway's own sentence, as `detail` carries it: what must NOT be shown for a code that has one in the catalogue. */
const DETAIL = "Gatewayens egen mening i kastarens språk.";

/**
 * The arguments a sentence names: every argument of its ICU syntax tree, the ones a `select` or a plural chooses on and the ones its
 * branches take. A scan for `{name}` would read the one-word branch of a select ("{Monday}") as an argument, and does not tell an
 * argument from the text a branch says.
 */
const argumentsOf = (sentence: string): string[] => {
  const names = (elements: readonly MessageFormatElement[]): string[] =>
    elements.flatMap((element) => {
      if (element.type === TYPE.literal || element.type === TYPE.pound) return [];
      if (element.type === TYPE.select || element.type === TYPE.plural) {
        return [element.value, ...Object.values(element.options).flatMap((option) => names(option.value))];
      }
      return [element.value];
    });
  return [...new Set(names(parse(sentence)))].sort();
};

/** What a declared name stands for: the name, without the `?` that says the gateway sends it for some cases only. */
const nameOf = (declared: string): string => (declared.endsWith("?") ? declared.slice(0, -1) : declared);
/** The declared names the gateway must send for the sentence to be said at all. */
const requiredOf = (code: string): string[] => PROBLEM_CODES[code]!.filter((declared) => !declared.endsWith("?"));

/** The sentence with its arguments filled by hand, so the expectation does not lean on the formatter under test. */
const filled = (sentence: string, values: Record<string, string | number>): string =>
  sentence.replace(/\{(\w+)\}/g, (_match, name: string) => String(values[name]));

/**
 * The codes whose sentence chooses on one of its params (a `select` on the reason): filled by hand it would be the formatter's job done
 * twice, so each is said in a describe of its own below, branch by branch.
 */
const SELECTING = new Set(["MASTER_LESSON_REFUSED", "LESSON_LOG_TOO_LONG", "SWAP_BREAKS_BOARD_RULE", "SCHEDULE_BUSY", "EXAM_WINDOW", "TOO_MANY_REQUESTS",
  // K2c: said branch by branch in "K2c and K2d, the sentences that choose" below.
  "ACADEMIC_YEAR_STRANDS_ROWS", "BLOCK_POSTS_UNKNOWN", "CLOCK_OFF_GRID", "CLOCK_WHOLE_MINUTES", "CONSTRAINT_RESOURCE_MISMATCH", "DATE_OUTSIDE_ACADEMIC_YEAR",
  "DATE_INVALID", "DUTY_DATE_OUTSIDE_YEAR", "DUTY_SLOTS_OVERLAP", "IMPORT_NUL_CHARACTER", "IMPORT_PERSONAL_NUMBER", "LOCAL_TIMPLAN_NAME_TAKEN", "LUNCH_CLOCK_OUT_OF_DAY",
  "OVERRIDE_WITHOUT_POST", "PERSON_HAS_GUARDIAN_LINKS", "PERSON_HAS_STAFF_ROWS", "PERSON_RECORDED_TIMPLAN_DECISION", "RESOURCE_TYPE_IN_USE", "ROOM_HAS_PLACEMENTS", "ROOM_MOVE_LESSON_HELD",
  "ROOM_SOLE_LOCK", "SHIFT_DATE_OUTSIDE_YEAR", "SHIFT_NO_SUCH_WEEKDAY", "STAFF_RECORD_NEEDS_TEACHER", "STUDENTS_NOT_ACTIVE", "TIMPLAN_VERSION_OTHER_SCHOOL_FORM",
  // F1c: every reason of *Ångra allt* in the same table.
  "FIRST_SCHEDULE_NOT_UNDOABLE",
  // V2b2: the reasons of the handover's *Ångra allt*, and which of the two teachers is gone.
  "TEACHER_HANDOVER_NOT_UNDOABLE", "TEACHER_HANDOVER_PERSON_GONE",
  // K2d, likewise.
  "ADDRESS_REQUIRED", "BOARD_FILL_TOO_MANY", "DAY_MOVE_NOT_SCHEDULED", "DAY_MOVE_RULES", "EXTRA_LESSON_RULES", "HALF_HAS_SUBJECT", "IMPORT_NO_ROW_FITS_THE_YEAR", "IMPORT_UNREADABLE", "IMPORT_XLSX_UNREADABLE", "MERGE_NOT_THE_SAME", "RESOURCE_IS_LET_OUT", "SCHOOL_PART_OVERLAPS", "TERM_ADJUSTED_POST_INVALID",
  // A pupil whose first day is ahead: both choose on how many.
  "GROUP_PUPIL_NOT_STARTED", "PUPIL_CHANGE_START_IN_TEACHING_GROUPS"]);

const CODES = Object.keys(PROBLEM_CODES);

describe("a problem with a code the web has a sentence for", () => {
  it("lists codes", () => {
    expect(CODES.length).toBeGreaterThan(0);
    expect(CODES).toContain("DATABASE_BUSY");
  });

  describe.each([
    ["sv", swedish, sv],
    ["en", english, en],
  ] as const)("in %s", (_name, translator, messages) => {
    it.each(CODES.filter((code) => !SELECTING.has(code)))("%s is said as the catalogue's sentence, not as the gateway's", (code) => {
      const error = apiError(code === "DATABASE_BUSY" ? 503 : 409, DETAIL, code, SENT[code]);
      const expected = filled(sentencesOf(messages)[code]!, SENT[code] ?? {});
      const shown = apiErrorText(error, translator);
      expect(shown).toBe(expected);
      expect(shown).not.toBe(DETAIL);
      // A sentence that was not filled, or the translator's own fallback for a key it has not got.
      expect(shown).not.toMatch(/[{}]|common\.codes|codes\./);
    });
  });

  it("is the same sentence whatever the gateway wrote as detail, and an empty detail makes no difference", () => {
    for (const detail of ["No such limit.", "Salsbytet skulle krocka med en annan lektion i samma sal.", ""]) {
      expect(apiErrorText(apiError(409, detail, "ROOM_CLASH"), swedish)).toBe(
        "Salsbytet skulle krocka med en annan lektion i samma sal. Inget ändrades.",
      );
      expect(apiErrorText(apiError(409, detail, "ROOM_CLASH"), english)).toBe(
        "The room change would clash with another lesson in the same room. Nothing was changed.",
      );
    }
  });

  it("says the busy server in the reader's language, which the gateway's English detail does not", () => {
    const busy = apiError(503, "The server is busy right now, and nothing was done. Try again in a moment.", "DATABASE_BUSY");
    expect(apiErrorText(busy, swedish)).toBe("Servern är upptagen just nu, och inget har gjorts. Försök igen om en stund.");
    expect(apiErrorText(busy, english)).toBe("The server is busy right now, and nothing was done. Try again in a moment.");
  });

  it("says a transaction that ran out of its time as its own sentence, a 500 as it was: not the general 'something went wrong', and not that nothing was saved", () => {
    const detail = "It took longer than the server allows. Check what was saved before you try again.";
    const timedOut = apiError(500, detail, "TRANSACTION_TIMED_OUT");
    expect(apiErrorText(timedOut, swedish)).toBe("Det tog längre tid än servern tillåter. Titta efter vad som hann sparas innan du försöker igen.");
    expect(apiErrorText(timedOut, english)).toBe(detail);
    expect(apiErrorText(timedOut, swedish)).not.toBe(sv.common.problemServer);
    expect(apiErrorText(timedOut, swedish)).not.toMatch(/ingenting|inget /i);
    expect(apiErrorText(timedOut, english)).not.toMatch(/nothing/i);
    // The same 500 without the code is the general sentence it always was.
    expect(apiErrorText(apiError(500, "An unexpected database error occurred."), swedish)).toBe(sv.common.problemServer);
  });

  it("says a read that ran out of its time without sending the reader to look for what was saved, and as its own sentence, not the general 'something went wrong'", () => {
    const detail = "It took longer than the server allows. Try again in a moment, or ask for less at a time.";
    const timedOut = apiError(500, detail, "READ_TIMED_OUT");
    expect(apiErrorText(timedOut, swedish)).toBe("Det tog längre tid än servern tillåter. Försök igen om en stund, eller be om mindre åt gången.");
    expect(apiErrorText(timedOut, english)).toBe(detail);
    expect(apiErrorText(timedOut, swedish)).not.toBe(sv.common.problemServer);
    expect(apiErrorText(timedOut, swedish)).not.toMatch(/sparas/i);
    expect(apiErrorText(timedOut, english)).not.toMatch(/saved/i);
  });

  it("says each answer of the body parser, with each of the sentences the filter words its code with, as a general sentence in the reader's language", () => {
    // The filter's five: a body too large and one with too many fields (413), one that is not JSON (400), an encoding and a character set it will not read (415).
    const SENTENCES: ReadonlyArray<readonly [number, string, string, "problemTooLarge" | "problemBadRequest"]> = [
      [413, "REQUEST_BODY_TOO_LARGE", "The request body is too large. Split the import into smaller files and upload them one at a time.", "problemTooLarge"],
      [413, "REQUEST_BODY_TOO_LARGE", "The request body has too many fields.", "problemTooLarge"],
      [400, "REQUEST_BODY_NOT_JSON", "The request body is not valid JSON.", "problemBadRequest"],
      [415, "REQUEST_ENCODING_UNSUPPORTED", "The request body uses an unsupported content encoding.", "problemBadRequest"],
      [415, "REQUEST_ENCODING_UNSUPPORTED", "The request body uses an unsupported character set. Send it as UTF-8.", "problemBadRequest"],
    ];
    for (const [status, code, detail, key] of SENTENCES) {
      expect(apiErrorText(apiError(status, detail, code), swedish)).toBe(sv.common[key]);
      expect(apiErrorText(apiError(status, detail, code), english)).toBe(en.common[key]);
    }
  });

  it("says a sentence that is only the filter's log as the general one, ahead of the table, whatever code it is sent with", () => {
    // GATEWAY_LOG is asked first (lib/api-error-text.ts generalKey) and the table after: a code the table holds does not bring a log's English back.
    const log = "The request body is too large. Split the import into smaller files and upload them one at a time.";
    expect(apiErrorText(apiError(413, log, "DATABASE_BUSY"), swedish)).toBe(sv.common.problemTooLarge);
    expect(apiErrorText(apiError(413, log, "DATABASE_BUSY"), english)).toBe(en.common.problemTooLarge);
  });

  it("fills the sentence from the params the gateway sent", () => {
    const tooLong = apiError(400, "topic: högst 200 tecken.", "LESSON_LOG_TOO_LONG", { field: "topic", max: 200 });
    expect(apiErrorText(tooLong, swedish)).toBe("Ämnet är för långt: högst 200 tecken.");
    expect(apiErrorText(tooLong, english)).toBe("The topic is too long: at most 200 characters.");
    const clash = apiError(400, "x", "TEMPLATE_FIELDS_CONFLICT", { a: "firstName", b: "fullName" });
    expect(apiErrorText(clash, swedish)).toBe("Fälten firstName och fullName läser samma celler och kan inte placeras tillsammans.");
  });

  it("falls back to the gateway's sentence when an argument the sentence takes did not arrive, never to the translator's fallback", () => {
    const withArguments = CODES.filter((code) => requiredOf(code).length > 0);
    expect(withArguments.length).toBeGreaterThan(0);
    for (const code of withArguments) {
      for (const sent of [undefined, {}, { unrelated: 1 }, ...requiredOf(code).map((name) => ({ ...SENT[code], [name]: undefined }))]) {
        const error = apiError(400, DETAIL, code, sent);
        expect(apiErrorText(error, swedish)).toBe(DETAIL);
        expect(apiErrorText(error, english)).toBe(DETAIL);
      }
    }
  });

  it("takes only a string or a finite number for an argument", () => {
    for (const value of [null, true, ["7A"], { name: "7A" }, Number.NaN, Number.POSITIVE_INFINITY]) {
      const error = apiError(400, DETAIL, "TIMPLAN_CREDIT_GROUP_OF_ANOTHER_YEAR", { groupName: value, yearName: "2026/27" });
      expect(apiErrorText(error, swedish)).toBe(DETAIL);
    }
    const ok = apiError(400, DETAIL, "TIMPLAN_CREDIT_GROUP_OF_ANOTHER_YEAR", { groupName: 7, yearName: "2026/27" });
    expect(apiErrorText(ok, swedish)).toBe("Gruppen 7 hör till ett annat läsår än 2026/27.");
  });

  it("asks the translator for keys only, never for `has`, with values only for a sentence that takes any", () => {
    const asked: Array<[string, unknown]> = [];
    const echo: ProblemLookup = (key, values) => {
      asked.push([key, values]);
      return `common.${key}`;
    };
    expect(apiErrorText(apiError(503, DETAIL, "DATABASE_BUSY"), echo)).toBe("common.codes.DATABASE_BUSY");
    expect(apiErrorText(apiError(400, DETAIL, "LESSON_LOG_TOO_LONG", { field: "topic", max: 200 }), echo)).toBe("common.codes.LESSON_LOG_TOO_LONG");
    expect(asked).toEqual([
      ["codes.DATABASE_BUSY", undefined],
      ["codes.LESSON_LOG_TOO_LONG", { field: "topic", max: 200 }],
    ]);
  });
});

/**
 * MASTER_LESSON_REFUSED (src/calendar/lesson-refusal.ts): one sentence that chooses on the reason, so each reason is said here with what
 * the gateway sends for it (src/calendar/lesson-judge.ts), in both languages, through the real translator.
 */
describe("MASTER_LESSON_REFUSED, said reason by reason", () => {
  const other = { otherKind: "LESSON", className: "8B", subjectName: "Kemi", day: 1, start: "13:10", end: "14:10" };
  const CASES: ReadonlyArray<readonly [string, Record<string, string | number>, string, string]> = [
    ["TEACHER", other, "Läraren har redan Kemi med 8B, måndag 13:10–14:10.", "The teacher already has Kemi with 8B, Monday 13:10–14:10."],
    ["ROOM", { ...other, day: 2 }, "Salen är redan upptagen av Kemi med 8B, tisdag 13:10–14:10.", "The room is already taken by Kemi with 8B, Tuesday 13:10–14:10."],
    ["GROUP", { ...other, day: 5 }, "Klassen har redan Kemi med 8B, fredag 13:10–14:10.", "The class already has Kemi with 8B, Friday 13:10–14:10."],
    [
      "PUPILS",
      { ...other, day: 3 },
      "Elever i klassen är också med i en annan grupp som har Kemi med 8B, onsdag 13:10–14:10.",
      "Pupils of the class are also in another group that has Kemi with 8B, Wednesday 13:10–14:10.",
    ],
    ["GROUP", { ...other, pupilTime: 1, note: "Klassen är upptagen med ombyte eller dusch." }, "Klassen är upptagen med ombyte eller dusch kring Kemi med 8B, måndag 13:10–14:10.", "The class is busy changing or showering around Kemi with 8B, Monday 13:10–14:10."],
    ["GROUP", { ...other, pupilTime: 1, note: "Klassen är upptagen med ombyte eller dusch.", minutes: 25, withMinutes: 1 }, "Klassen är upptagen med ombyte eller dusch kring Kemi med 8B, måndag 13:10–14:10: eleverna behöver 25 minuter mellan lektionerna.", "The class is busy changing or showering around Kemi with 8B, Monday 13:10–14:10: the pupils need 25 minutes between the lessons."],
    [
      "CHANGEOVER",
      { resource: "DAY", minutes: 10 },
      "Ombyte, dusch eller marginalen mellan lektioner går över skoldagens kant (kl. 08.00–18.00).",
      "The changing time, the shower or the margin between lessons runs past the edge of the school day (08:00–18:00).",
    ],
    [
      "CHANGEOVER",
      { ...other, resource: "TEACHER", minutes: 10 },
      "Läraren behöver 10 minuter mellan lektionerna, och Kemi med 8B, måndag 13:10–14:10 står för nära.",
      "The teacher needs 10 minutes between lessons, and Kemi with 8B, Monday 13:10–14:10 stands too close.",
    ],
    [
      "CHANGEOVER",
      { ...other, day: 2, resource: "ROOM", minutes: 5 },
      "Salen behöver 5 minuter mellan lektionerna, och Kemi med 8B, tisdag 13:10–14:10 står för nära.",
      "The room needs 5 minutes between lessons, and Kemi with 8B, Tuesday 13:10–14:10 stands too close.",
    ],
    [
      "CHANGEOVER",
      { ...other, day: 3, resource: "GROUP", minutes: 15 },
      "Klassen behöver 15 minuter mellan lektionerna, och Kemi med 8B, onsdag 13:10–14:10 står för nära.",
      "The class needs 15 minutes between lessons, and Kemi with 8B, Wednesday 13:10–14:10 stands too close.",
    ],
    ["AVAILABILITY", { resource: "TEACHER" }, "Läraren är markerad som inte tillgänglig då.", "The teacher is marked as unavailable then."],
    ["AVAILABILITY", { resource: "ROOM" }, "Salen är markerad som inte tillgänglig då.", "The room is marked as unavailable then."],
    ["AVAILABILITY", { resource: "GROUP" }, "Klassen är markerad som inte tillgänglig då.", "The class is marked as unavailable then."],
    ["SCHOOL_DAY", {}, "Lektionen ligger utanför skoldagen: måndag till fredag.", "The lesson is outside the school day: Monday to Friday."],
    ["FRAME", {}, "Tiden ligger utanför ramtiden för klassens stadium.", "The time is outside the frame time of the class's stage."],
    ["LUNCH", {}, "Tiden ligger på klassens lunch.", "The time is on the class's lunch."],
    ["GRADE_RULE", {}, "Tiden är stängd för klassens årskurs.", "The time is closed to the class's year."],
    ["OTHER_SCHOOL", { schools: "Norra skolan, Södra skolan" }, "Tiden är upptagen av Norra skolan, Södra skolan.", "The time is held by Norra skolan, Södra skolan."],
  ];

  it.each(CASES)("%s %j", (reason, params, inSwedish, inEnglish) => {
    const error = apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason, reasons: reason, ...params });
    expect(apiErrorText(error, swedish)).toBe(inSwedish);
    expect(apiErrorText(error, english)).toBe(inEnglish);
  });

  it("is said with no value for a name only another reason sends, and the whole sentence falls back to `detail` without the reason", () => {
    // FRAME sends no class, no subject and no clock: the names are passed empty, and the branch that is chosen never reads them.
    for (const reason of ["SCHOOL_DAY", "FRAME", "LUNCH", "GRADE_RULE"]) {
      const said = apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason }), swedish);
      expect(said).not.toBe(DETAIL);
      expect(said).not.toMatch(/[{}]|common\.codes|codes\./);
    }
    expect(apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", {}), swedish)).toBe(DETAIL);
    expect(apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason: ["TEACHER"] }), english)).toBe(DETAIL);
  });

  it("falls to the gateway's own sentence for a reason it has no words for, and for a clash that names no other lesson", () => {
    // A newer gateway's reason is not "the class already has ...", and a clash with no lesson is not "... with , day  –".
    expect(apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason: "SOMETHING_NEW", ...other }), swedish)).toBe(DETAIL);
    expect(apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason: "TEACHER" }), swedish)).toBe(DETAIL);
    expect(apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason: "PUPILS", reasons: "PUPILS" }), english)).toBe(DETAIL);
    expect(apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason: "OTHER_SCHOOL" }), swedish)).toBe(DETAIL);
    // The corridor with no minutes, or with no lesson it is about, is no sentence either.
    expect(apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason: "CHANGEOVER", ...other }), swedish)).toBe(DETAIL);
    expect(apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason: "CHANGEOVER", minutes: 10 }), swedish)).toBe(DETAIL);
    // The rules that name no lesson are said without one.
    expect(apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason: "FRAME" }), swedish)).toBe("Tiden ligger utanför ramtiden för klassens stadium.");
  });

  it("names a day of the week the sentence has no word for as a day number, in both languages", () => {
    const error = apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason: "TEACHER", ...other, day: 9 });
    expect(apiErrorText(error, swedish)).toBe("Läraren har redan Kemi med 8B, dag 9 13:10–14:10.");
    expect(apiErrorText(error, english)).toBe("The teacher already has Kemi with 8B, day 9 13:10–14:10.");
  });

  it("is said for a Saturday and a Sunday, which a school with a weekend lesson has", () => {
    expect(apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason: "ROOM", ...other, day: 6 }), swedish)).toContain("lördag");
    expect(apiErrorText(apiError(409, DETAIL, "MASTER_LESSON_REFUSED", { reason: "ROOM", ...other, day: 7 }), english)).toContain("Sunday");
  });
});

describe("LANGUAGE_BLOCK_HAS_OTHER_LESSONS, which two things can cause (g452 L-5)", () => {
  it("names each cause with the way out of it, and says that a rename also serves the other", () => {
    const error = apiError(409, "Blockets poster har andra lektioner.", "LANGUAGE_BLOCK_HAS_OTHER_LESSONS");
    const said = apiErrorText(error, swedish);
    expect(said).toMatch(/Har de andra lektioner: ändra blockets lektioner med Ändra lektioner/);
    expect(said).toMatch(/Har de andra veckor: byt namn på blocket, så skapas ett nytt\. Det går också när lektionerna skiljer sig åt\./);
    const saidEnglish = apiErrorText(error, english);
    expect(saidEnglish).toMatch(/If the lessons differ: change the block's lessons/);
    expect(saidEnglish).toMatch(/If the weeks differ: rename the block, so a new one is created\. That also works when the lessons differ\./);
  });
});

/**
 * LESSON_LOG_TOO_LONG says which text is too long (g452 L-4): the gateway sends the field it measured, and a field the sentence has no word for
 * is said as "the text" rather than not said, so that a sentence is never left with a hole in it.
 */
describe("LESSON_LOG_TOO_LONG, said field by field", () => {
  it.each([
    ["topic", "Ämnet är för långt: högst 200 tecken.", "The topic is too long: at most 200 characters."],
    ["homework", "Läxan är för lång: högst 200 tecken.", "The homework is too long: at most 200 characters."],
    ["body", "Notisen är för lång: högst 200 tecken.", "The note is too long: at most 200 characters."],
    ["something-new", "Texten är för lång: högst 200 tecken.", "The text is too long: at most 200 characters."],
  ])("%s", (field, sv, en) => {
    const error = apiError(400, `${field}: högst 200 tecken.`, "LESSON_LOG_TOO_LONG", { field, max: 200 });
    expect(apiErrorText(error, swedish)).toBe(sv);
    expect(apiErrorText(error, english)).toBe(en);
  });

  it("falls back to the gateway's own sentence when the field is not sent, as for any code whose params are missing", () => {
    const error = apiError(400, "topic: högst 200 tecken.", "LESSON_LOG_TOO_LONG", { max: 200 });
    expect(apiErrorText(error, swedish)).toBe("topic: högst 200 tecken.");
  });
});

/**
 * SWAP_BREAKS_BOARD_RULE names the rule the swap would have broken (g557 L-6): the gateway sends it beside the code, flat, and a gateway that does not (older, or
 * a rule the sentence has no word for) gets the sentence it always had.
 */
describe("SWAP_BREAKS_BOARD_RULE, said rule by rule", () => {
  it.each([
    ["LUNCH", "Bytet skulle lägga en lektion mot klassens lunch. Inget ändrades.", "The swap would put a lesson against the class's lunch. Nothing was changed."],
    ["FRAME", "Bytet skulle lägga en lektion mot ramtiden. Inget ändrades.", "The swap would put a lesson against the frame time. Nothing was changed."],
    ["GRADE_RULE", "Bytet skulle lägga en lektion mot en regel för årskursen. Inget ändrades.", "The swap would put a lesson against a rule for the year. Nothing was changed."],
    ["OTHER_SCHOOL", "Bytet skulle lägga en lektion mot en annan skolas tid. Inget ändrades.", "The swap would put a lesson against another school's time. Nothing was changed."],
    ["SOMETHING_NEW", "Bytet skulle lägga en lektion mot en regel som schemat håller. Inget ändrades.", "The swap would put a lesson against a rule the timetable keeps. Nothing was changed."],
  ])("%s", (rule, sv, en) => {
    const error = apiError(409, "Bytet skulle lägga en lektion mot en regel som schemat håller. Inget ändrades.", "SWAP_BREAKS_BOARD_RULE", { rule });
    expect(apiErrorText(error, swedish)).toBe(sv);
    expect(apiErrorText(error, english)).toBe(en);
  });

  it("is the general sentence when no rule is sent", () => {
    const error = apiError(409, "x", "SWAP_BREAKS_BOARD_RULE");
    expect(apiErrorText(error, swedish)).toBe("Bytet skulle lägga en lektion mot en regel som schemat håller. Inget ändrades.");
  });
});

/**
 * SCHEDULE_BUSY says what it is that holds the grundschema (g568b L-6): the gateway sends `by` flat, the sentence is the one the gateway's own says (so that a Swedish
 * reader loses nothing, and an English one gets their language), and a value this web does not know is the gateway's own sentence.
 */
describe("SCHEDULE_BUSY, said by what holds the grundschema", () => {
  it.each([
    ["RUN", "Grundschemat skrivs om av en annan körning just nu. Försök igen om en stund.", "The base timetable is being rewritten by another run right now. Try again in a moment."],
    [
      "LESSON",
      "En annan ändring håller just den här lektionen eller lunchfönstret samma dag och måste bli klar först. Försök igen om en stund.",
      "Another change holds this lesson or the lunch window's day and has to finish first. Try again in a moment.",
    ],
    [
      "EDIT",
      "Grundschemat skrivs om just nu: ett schemaförslag tillämpas, en ändring av flera lektioner görs, Ta in skriver, Generera sparar eller en version återställs. Försök igen om en stund.",
      "The base timetable is being rewritten right now: a proposal is being applied, a change of several lessons is being made, Take into the schedule is writing, Generera is saving or a version is being restored. Try again in a moment.",
    ],
    ["OTHER", "Grundschemat skrivs om just nu. Försök igen om en stund.", "The base timetable is being rewritten right now. Try again in a moment."],
  ])("%s", (by, sv, en) => {
    const error = apiError(409, "En mening som gatewayen sa.", "SCHEDULE_BUSY", { by });
    expect(apiErrorText(error, swedish)).toBe(sv);
    expect(apiErrorText(error, english)).toBe(en);
  });

  it("is the gateway's own sentence for a value this web has no words for, and when none is sent", () => {
    expect(apiErrorText(apiError(409, "Gatewayens egen mening.", "SCHEDULE_BUSY", { by: "SOMETHING_NEW" }), swedish)).toBe("Gatewayens egen mening.");
    expect(apiErrorText(apiError(409, "Gatewayens egen mening.", "SCHEDULE_BUSY"), swedish)).toBe("Gatewayens egen mening.");
  });
});

/**
 * EXAM_WINDOW has seven reasons in one code (g452 L-2): the gateway sends which, flat, and the web says each in both languages; a reason it has no words for is the
 * gateway's own sentence, which names the field.
 */
describe("EXAM_WINDOW, said reason by reason", () => {
  it.each([
    ["DATE", "Provets fönster ska börja och sluta på en dag som finns i kalendern.", "The exam's window must begin and end on a day that is in the calendar."],
    ["YEAR", "Läsåret finns inte.", "The school year does not exist."],
    ["LENGTH", "Fönstret ska börja före sitt slut och rymma högst 31 dagar.", "The window must begin before it ends and hold at most 31 days."],
    ["INSIDE_YEAR", "Fönstret ska ligga inom läsåret.", "The window must lie within the school year."],
    ["FIXED", "Ett fast prov har ett datum och en starttid, och inga dagliga gränser.", "A fixed exam has a date and a start time, and no daily limits."],
    ["START", "Bara ett fast prov har en starttid.", "Only a fixed exam has a start time."],
    ["LIMITS", "De dagliga gränserna ska ligga i ordning: tidigaste start före senaste slut.", "The daily limits must be in order: the earliest start before the latest end."],
  ])("%s", (reason, sv, en) => {
    const error = apiError(400, "windowTo: en mening gatewayen sa.", "EXAM_WINDOW", { reason });
    expect(apiErrorText(error, swedish)).toBe(sv);
    expect(apiErrorText(error, english)).toBe(en);
  });

  it("is the gateway's own sentence for a reason this web has no words for, and when none is sent", () => {
    expect(apiErrorText(apiError(400, "windowTo: fönstret är konstigt.", "EXAM_WINDOW", { reason: "SOMETHING_NEW" }), swedish)).toBe("windowTo: fönstret är konstigt.");
    expect(apiErrorText(apiError(400, "windowTo: fönstret är konstigt.", "EXAM_WINDOW"), swedish)).toBe("windowTo: fönstret är konstigt.");
  });
});

describe("a problem whose code the web has no sentence for", () => {
  it("still shows the gateway's sentence", () => {
    expect(apiErrorText(apiError(409, "Rummet är dubbelbokat.", "ROOM_DOUBLE_BOOKED_TOMORROW"), swedish)).toBe("Rummet är dubbelbokat.");
    expect(apiErrorText(apiError(404, "No such thing.", "NOTHING_LIKE_IT", { name: "x" }), english)).toBe("No such thing.");
    // A 404 or a 5xx with a code is the thrower's too, as before.
    expect(apiErrorText(apiError(503, "Tjänsten är nere.", "SOME_OTHER_OUTAGE"), swedish)).toBe("Tjänsten är nere.");
  });

  it("is not fooled by a code that names a property every object has", () => {
    for (const code of ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"]) {
      expect(apiErrorText(apiError(400, DETAIL, code), swedish)).toBe(DETAIL);
    }
  });

  it("is still said as a status for a refusal with no code at all", () => {
    expect(apiErrorText(apiError(503, "Service Unavailable"), swedish)).toBe("Något gick fel hos oss. Försök igen om en stund.");
    expect(apiErrorText(apiError(404, "The requested resource does not exist."), english)).toBe(
      "What you tried to reach no longer exists. Reload the page and try again.",
    );
  });
});

describe("the list and the catalogues", () => {
  it("has the same codes as common.codes in Swedish and in English, no more and no fewer", () => {
    expect(Object.keys(sentencesOf(sv)).sort()).toEqual([...CODES].sort());
    expect(Object.keys(sentencesOf(en)).sort()).toEqual([...CODES].sort());
  });

  it("holds names of codes, in the gateway's own shape (a code is a name, not a sentence)", () => {
    for (const code of CODES) expect(code).toMatch(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/);
  });

  it.each(CODES)("%s: the arguments the list declares are the ones both sentences take", (code) => {
    const declared = PROBLEM_CODES[code]!.map(nameOf).sort();
    expect(argumentsOf(sentencesOf(sv)[code]!)).toEqual(declared);
    expect(argumentsOf(sentencesOf(en)[code]!)).toEqual(declared);
  });

  it.each(CODES)("%s: is a whole sentence in each language, written for the reader and not for a log", (code) => {
    const swedishSentence = sentencesOf(sv)[code]!;
    const englishSentence = sentencesOf(en)[code]!;
    for (const sentence of [swedishSentence, englishSentence]) {
      expect(sentence).toMatch(/^[A-ZÅÄÖ{0-9]/);
      expect(sentence).toMatch(/[.!?]$/);
      // The gateway's convention for naming the field ("name: ...", "gradeFrom, gradeTo: ...") is for a client, not for a reader.
      expect(sentence).not.toMatch(/^[a-zA-Z]+(?:, [a-zA-Z]+)*: /);
    }
    // Written in its own language: the English one has no Swedish letters, and is not the Swedish one.
    expect(englishSentence).not.toMatch(/[åäöÅÄÖ]/);
    expect(englishSentence).not.toBe(swedishSentence);
  });
});

/** TOO_MANY_REQUESTS says how long to wait, and says one second in the singular: the guards never answer less than 1. */
describe("TOO_MANY_REQUESTS, said by the wait", () => {
  it.each([
    [1, "För många förfrågningar på kort tid. Försök igen om 1 sekund.", "Too many requests in a short time. Try again in 1 second."],
    [30, "För många förfrågningar på kort tid. Försök igen om 30 sekunder.", "Too many requests in a short time. Try again in 30 seconds."],
    [600, "För många förfrågningar på kort tid. Försök igen om 600 sekunder.", "Too many requests in a short time. Try again in 600 seconds."],
  ])("%s s", (seconds, sv, en) => {
    const error = apiError(429, "Too many requests. Try again shortly.", "TOO_MANY_REQUESTS", { seconds });
    expect(apiErrorText(error, swedish)).toBe(sv);
    expect(apiErrorText(error, english)).toBe(en);
  });

  it("is said from the code and not as the log's sentence of Nest's own 429, which the web says in general words", () => {
    expect(apiErrorText(apiError(429, "ThrottlerException: Too Many Requests"), swedish)).toBe("För många förfrågningar på kort tid. Vänta en stund och försök igen.");
  });
});

/**
 * K2c: the sentences that choose (a `select` or a plural on what the gateway sends), each branch said in both languages through the real translator. The strings are written here by hand:
 * a branch swapped in the catalogue, or a select that lost a token, says something else than this.
 */
describe("K2c and K2d, the sentences that choose", () => {
  const CASES: ReadonlyArray<readonly [string, Record<string, string | number>, string, string]> = [
    ["DAY_MOVE_NOT_SCHEDULED", { status: "CANCELLED" }, "Lektionen är inställd. Återinsätt den först.", "The lesson is cancelled. Reinstate it first."],
    ["DAY_MOVE_NOT_SCHEDULED", { status: "COMPLETED" }, "Lektionen är genomförd och kan inte flyttas.", "The lesson has been completed and cannot be moved."],
    ["DAY_MOVE_RULES", { rules: "FRAME" }, "Flytten bryter mot stadiets ramtid, som inte har godkänts. Se över den nya tiden och försök igen.", "The move breaks the stage’s frame time, which has not been accepted. Look at the new time again and retry."],
    ["DAY_MOVE_RULES", { rules: "LUNCH" }, "Flytten bryter mot klassens lunch, som inte har godkänts. Se över den nya tiden och försök igen.", "The move breaks the class’s lunch, which has not been accepted. Look at the new time again and retry."],
    ["EXTRA_LESSON_RULES", { rules: "FRAME" }, "Lektionen bryter mot stadiets ramtid, som inte har godkänts. Se över tiden och försök igen.", "The lesson breaks the stage’s frame time, which has not been accepted. Look at the time again and retry."],
    ["EXTRA_LESSON_RULES", { rules: "LUNCH" }, "Lektionen bryter mot klassens lunch, som inte har godkänts. Se över tiden och försök igen.", "The lesson breaks the class’s lunch, which has not been accepted. Look at the time again and retry."],
    ["EXTRA_LESSON_RULES", { rules: "FRAME,LUNCH" }, "Lektionen bryter mot stadiets ramtid och klassens lunch, som inte har godkänts. Se över tiden och försök igen.", "The lesson breaks the stage’s frame time and the class’s lunch, which has not been accepted. Look at the time again and retry."],
    ["DAY_MOVE_RULES", { rules: "FRAME,LUNCH" }, "Flytten bryter mot stadiets ramtid och klassens lunch, som inte har godkänts. Se över den nya tiden och försök igen.", "The move breaks the stage’s frame time and the class’s lunch, which has not been accepted. Look at the new time again and retry."],
    ["CLOCK_WHOLE_MINUTES", { which: "LUNCH_START", slot: 5 }, "Starttiden anges i hela minuter – schemaläggaren räknar i 5-minuterssteg, och sekunder går inte att lägga på det rutnätet.", "The start time must be given in whole minutes – the scheduler works in 5-minute steps, and seconds cannot be placed on that grid."],
    ["CLOCK_WHOLE_MINUTES", { which: "WINDOW_END", slot: 5 }, "Fönstrets sluttid anges i hela minuter – schemaläggaren räknar i 5-minuterssteg, och sekunder går inte att lägga på det rutnätet.", "The window's end time must be given in whole minutes – the scheduler works in 5-minute steps, and seconds cannot be placed on that grid."],
    ["LUNCH_CLOCK_OUT_OF_DAY", { which: "LUNCH_END" }, "Sluttiden måste ligga mellan 08:00 och 18:00.", "The end time must be between 08:00 and 18:00."],
    ["CLOCK_OFF_GRID", { which: "LUNCH_END", slot: 5, example: "11:00", next: "11:05" }, "Sluttiden måste ligga på ett helt 5-minutersintervall, till exempel 11:00 eller 11:05.", "The end time must be on a 5-minute step, for example 11:00 or 11:05."],
    ["CLOCK_OFF_GRID", { which: "WINDOW_START", slot: 5, example: "10:30", next: "10:35" }, "Fönstrets starttid måste ligga på ett helt 5-minutersintervall, till exempel 10:30 eller 10:35.", "The window's start time must be on a 5-minute step, for example 10:30 or 10:35."],
    ["IMPORT_PERSONAL_NUMBER", { rows: "3", last: "", count: 1, more: 0, source: "FILE" }, "Rad 3 har något som ser ut som ett personnummer eller ett TF-nummer. Rastra sparar inga personnummer, så ingenting har lästs in. Ta bort uppgiften ur filen och läs in den igen.", "Row 3: something there looks like a personal identity number or a TF number. Rastra stores no personal identity numbers, so nothing has been read in. Remove it from the file and read it in again."],
    ["IMPORT_PERSONAL_NUMBER", { rows: "2, 4", last: "", count: 23, more: 3, source: "ROSTER" }, "Posterna 2, 4 och 3 till har något som ser ut som ett personnummer eller ett TF-nummer. Rastra sparar inga personnummer, så ingenting har lästs in. Ta bort uppgiften och skicka listan igen.", "Entries 2, 4 and 3 more: something there looks like a personal identity number or a TF number. Rastra stores no personal identity numbers, so nothing has been read in. Remove it and send the list again."],
    ["IMPORT_NUL_CHARACTER", { rows: "2", last: "5", count: 2, more: 0, source: "FILE" }, "Raderna 2 och 5 har ett nolltecken (U+0000), som databasen inte kan spara. Ingenting har lästs in. Ta bort tecknet ur filen och läs in den igen.", "Rows 2 and 5: there is a null character (U+0000), which the database cannot store. Nothing has been read in. Remove the character from the file and read it in again."],
    ["IMPORT_PERSONAL_NUMBER", { rows: "3, 5", last: "7", count: 3, more: 0, source: "ROSTER" }, "Posterna 3, 5 och 7 har något som ser ut som ett personnummer eller ett TF-nummer. Rastra sparar inga personnummer, så ingenting har lästs in. Ta bort uppgiften och skicka listan igen.", "Entries 3, 5 and 7: something there looks like a personal identity number or a TF number. Rastra stores no personal identity numbers, so nothing has been read in. Remove it and send the list again."],
    ["DATE_INVALID", { value: "2026-13-45", kind: "NO_SUCH_DATE" }, "Datumet ”2026-13-45” finns inte.", "The date “2026-13-45” does not exist."],
    ["DATE_INVALID", { value: "5 maj", kind: "FORMAT" }, "Datumet ”5 maj” är inte giltigt. Skriv det som ÅÅÅÅ-MM-DD.", "The date “5 maj” is not valid. Write it as YYYY-MM-DD."],
    ["IMPORT_NUL_CHARACTER", { rows: "1", last: "", count: 1, more: 0, source: "ROSTER" }, "Post 1 har ett nolltecken (U+0000), som databasen inte kan spara. Ingenting har lästs in. Ta bort tecknet och skicka listan igen.", "Entry 1: there is a null character (U+0000), which the database cannot store. Nothing has been read in. Remove the character and send the list again."],
    ["RESOURCE_TYPE_IN_USE", { count: 1 }, "Slaget används av 1 resurs och kan inte tas bort. Byt slag på dem först.", "1 resource is of this type, so it cannot be removed. Change their type first."],
    ["RESOURCE_TYPE_IN_USE", { count: 3 }, "Slaget används av 3 resurser och kan inte tas bort. Byt slag på dem först.", "3 resources are of this type, so it cannot be removed. Change their type first."],
    ["ROOM_MOVE_LESSON_HELD", { state: "LOCKED" }, "En av lektionerna är låst och behåller sin sal.", "One of the lessons is locked and keeps its room."],
    ["ROOM_MOVE_LESSON_HELD", { state: "PARKED" }, "En av lektionerna är parkerad och behåller sin sal.", "One of the lessons is parked and keeps its room."],
    ["CONSTRAINT_RESOURCE_MISMATCH", { resourceType: "TEACHER" }, "Begränsningen måste peka på en lärare.", "The constraint must point at a teacher."],
    ["CONSTRAINT_RESOURCE_MISMATCH", { resourceType: "STUDENT_GROUP" }, "Begränsningen måste peka på en grupp.", "The constraint must point at a group."],
    ["CONSTRAINT_RESOURCE_MISMATCH", { resourceType: "SOMETHING" }, "Begränsningen måste peka på rätt sorts resurs.", "The constraint must point at the matching resource."],
    ["DATE_OUTSIDE_ACADEMIC_YEAR", { field: "startDate", start: "2026-08-17", end: "2027-06-11" }, "Startdatumet måste ligga inom läsåret (2026-08-17 – 2027-06-11).", "The start date must fall inside the school year (2026-08-17 – 2027-06-11)."],
    ["DATE_OUTSIDE_ACADEMIC_YEAR", { field: "endDate", start: "2026-08-17", end: "2027-06-11" }, "Slutdatumet måste ligga inom läsåret (2026-08-17 – 2027-06-11).", "The end date must fall inside the school year (2026-08-17 – 2027-06-11)."],
    ["STUDENTS_NOT_ACTIVE", { count: 1 }, "En person i listan är inte en aktiv elev i skolan.", "One person in the list is not an active student at this school."],
    ["STUDENTS_NOT_ACTIVE", { count: 4 }, "4 personer i listan är inte aktiva elever i skolan.", "4 people in the list are not active students at this school."],
    ["ACADEMIC_YEAR_STRANDS_ROWS", { requirements: 3, breaks: 0, duties: 1, periods: 0, shifts: 0, start: "2026-08-17", end: "2027-06-11" }, "Det skulle bli kvar rader utanför det nya läsåret (2026-08-17 – 2027-06-11). Timplansposter: 3. Uppdrag: 1. Flytta eller ta bort dem först.", "Rows would be left outside the new school year (2026-08-17 – 2027-06-11). Timplan posts: 3. Duties: 1. Move or clear them first."],
    ["ACADEMIC_YEAR_STRANDS_ROWS", { requirements: 0, breaks: 2, duties: 0, periods: 4, shifts: 5, start: "2026-08-17", end: "2027-06-11" }, "Det skulle bli kvar rader utanför det nya läsåret (2026-08-17 – 2027-06-11). Lov: 2. Tjänsteperioder: 4. Rastvaktspass: 5. Flytta eller ta bort dem först.", "Rows would be left outside the new school year (2026-08-17 – 2027-06-11). Breaks: 2. Employment periods: 4. Break supervision shifts: 5. Move or clear them first."],
    ["ROOM_HAS_PLACEMENTS", { shown: "Kemi 8B", more: 0, count: 1 }, "Salen är förlagd för Kemi 8B. Ta bort förläggningen först.", "The room has placements for Kemi 8B. Remove the placement first."],
    ["ROOM_HAS_PLACEMENTS", { shown: "Kemi 8B, Fysik 8B", more: 3, count: 8 }, "Salen är förlagd för Kemi 8B, Fysik 8B och 3 till. Ta bort förläggningarna först.", "The room has placements for Kemi 8B, Fysik 8B and 3 more. Remove the placements first."],
    ["ROOM_SOLE_LOCK", { subjects: "Kemi, Fysik", known: "YES" }, "Salen är den enda som är låst för Kemi, Fysik. Ta bort eller ändra låsningen först.", "The room is the only one locked for Kemi, Fysik. Remove or change the lock first."],
    ["ROOM_SOLE_LOCK", { subjects: "", known: "NO" }, "Salen är den enda som är låst för ett ämne. Ta bort eller ändra låsningen först.", "The room is the only one locked for a subject. Remove or change the lock first."],
    ["BLOCK_POSTS_UNKNOWN", { count: 1 }, "En post finns inte i skolan.", "One post does not exist at this school."],
    ["BLOCK_POSTS_UNKNOWN", { count: 3 }, "3 poster finns inte i skolan.", "3 posts do not exist at this school."],
    ["STAFF_RECORD_NEEDS_TEACHER", { what: "EMPLOYMENT" }, "En tjänst hör till en lärare. Elever och vårdnadshavare undervisar inte.", "An employment belongs to a teacher. Students and guardians do not teach."],
    ["STAFF_RECORD_NEEDS_TEACHER", { what: "ASSESSMENT" }, "En bedömning av omfattningen hör till en lärare. Elever och vårdnadshavare undervisar inte.", "A scope assessment belongs to a teacher. Students and guardians do not teach."],
    ["STAFF_RECORD_NEEDS_TEACHER", { what: "QUALIFICATION" }, "En behörighet hör till en lärare. Elever och vårdnadshavare undervisar inte.", "A qualification belongs to a teacher. Students and guardians do not teach."],
    ["STAFF_RECORD_NEEDS_TEACHER", { what: "DUTY" }, "Ett uppdrag hör till en lärare. Elever och vårdnadshavare undervisar inte.", "A duty belongs to a teacher. Students and guardians do not teach."],
    ["STAFF_RECORD_NEEDS_TEACHER", { what: "SHIFT" }, "Ett rastvaktspass hör till en lärare. Elever och vårdnadshavare undervisar inte.", "A break supervision shift belongs to a teacher. Students and guardians do not teach."],
    ["DUTY_SLOTS_OVERLAP", { row: 2, day: 1, start: "13:00", end: "14:00", otherStart: "12:30", otherEnd: "13:30" }, "Tid 2: måndag 13:00–14:00 överlappar 12:30–13:30 samma dag. Ett uppdrag håller en tid en gång.", "Time 2: Monday 13:00–14:00 overlaps 12:30–13:30 on the same day. A duty holds a time once."],
    ["DUTY_SLOTS_OVERLAP", { row: 3, day: 7, start: "09:00", end: "10:00", otherStart: "09:30", otherEnd: "10:30" }, "Tid 3: söndag 09:00–10:00 överlappar 09:30–10:30 samma dag. Ett uppdrag håller en tid en gång.", "Time 3: Sunday 09:00–10:00 overlaps 09:30–10:30 on the same day. A duty holds a time once."],
    ["DUTY_DATE_OUTSIDE_YEAR", { field: "validFrom", value: "2025-08-01", start: "2026-08-17", end: "2027-06-11" }, "Från (2025-08-01) ligger utanför läsåret (2026-08-17 – 2027-06-11). Ett uppdrag gäller inom sitt läsår; lämna fältet tomt för läsårets egen gräns.", "The start date (2025-08-01) is outside the school year (2026-08-17 – 2027-06-11). A duty applies within its school year; leave the field empty for the year's own limit."],
    ["SHIFT_DATE_OUTSIDE_YEAR", { field: "validTo", value: "2027-07-01", start: "2026-08-17", end: "2027-06-11" }, "Till (2027-07-01) ligger utanför läsåret (2026-08-17 – 2027-06-11). Ett pass gäller inom sitt läsår; lämna fältet tomt för läsårets egen gräns.", "The end date (2027-07-01) is outside the school year (2026-08-17 – 2027-06-11). A shift applies within its school year; leave the field empty for the year's own limit."],
    ["SHIFT_NO_SUCH_WEEKDAY", { day: 3, from: "2026-08-18", to: "2026-08-18" }, "Ingen onsdag ligger mellan 2026-08-18 och 2026-08-18, så passet skulle aldrig gå.", "No Wednesday falls between 2026-08-18 and 2026-08-18, so the shift would never run."],
    ["SHIFT_NO_SUCH_WEEKDAY", { day: 6, from: "2026-08-18", to: "2026-08-18" }, "Ingen lördag ligger mellan 2026-08-18 och 2026-08-18, så passet skulle aldrig gå.", "No Saturday falls between 2026-08-18 and 2026-08-18, so the shift would never run."],
    ["TIMPLAN_VERSION_OTHER_SCHOOL_FORM", { version: "SP-2022", ofForm: "SPECIALSKOLA", planForm: "GRUNDSKOLA" }, "SP-2022 är timplanen för specialskolan, och planen gäller grundskolan.", "SP-2022 is the timplan for special school, and the plan is for compulsory school."],
    ["TIMPLAN_VERSION_OTHER_SCHOOL_FORM", { version: "AG-2022", ofForm: "ANPASSAD_GRUNDSKOLA_AMNEN", planForm: "SAMESKOLA" }, "AG-2022 är timplanen för anpassade grundskolan (ämnen), och planen gäller sameskolan.", "AG-2022 is the timplan for adapted compulsory school (subjects), and the plan is for Sami school."],
    ["OVERRIDE_WITHOUT_POST", { count: 1 }, "En rad gäller en klass och ett ämne som timplanen inte ger någon post i det här läsåret.", "One row is for a class and a subject that the timplan gives no post in this school year."],
    ["OVERRIDE_WITHOUT_POST", { count: 2 }, "2 rader gäller en klass och ett ämne som timplanen inte ger någon post i det här läsåret.", "2 rows are for a class and a subject that the timplan gives no post in this school year."],
    ["LOCAL_TIMPLAN_NAME_TAKEN", { known: "YES", name: "Grundskolan 2026" }, "Det finns redan en lokal timplan som heter ”Grundskolan 2026”. Välj ett annat namn.", "There is already a local timplan called “Grundskolan 2026”. Choose another name."],
    ["LOCAL_TIMPLAN_NAME_TAKEN", { known: "NO", name: "" }, "Det finns redan en lokal timplan med det namnet. Välj ett annat namn.", "There is already a local timplan with that name. Choose another name."],
    ["PERSON_HAS_GUARDIAN_LINKS", { links: 1 }, "Personen är vårdnadshavare för ett barn. Rollen kan bara bytas om kopplingarna tas bort.", "The person is a guardian of one child. The role can only be changed if the links are removed."],
    ["PERSON_HAS_GUARDIAN_LINKS", { links: 3 }, "Personen är vårdnadshavare för 3 barn. Rollen kan bara bytas om kopplingarna tas bort.", "The person is a guardian of 3 children. The role can only be changed if the links are removed."],
    ["PERSON_HAS_STAFF_ROWS", { role: "STUDENT", employments: 1, qualifications: 3, duties: 0, shifts: 0, where: "PEOPLE" }, "Personen kan inte bli elev medan det här finns registrerat: 1 tjänst. 3 behörigheter. Ta bort dem under Personer först.", "The person cannot become a student while this is registered: 1 employment. 3 qualifications. Remove them under People first."],
    ["PERSON_HAS_STAFF_ROWS", { role: "GUARDIAN", employments: 0, qualifications: 0, duties: 2, shifts: 1, where: "BOTH" }, "Personen kan inte bli vårdnadshavare medan det här finns registrerat: 2 uppdrag. 1 rastvaktspass. Ta bort dem under Personer och Rastvaktsschema först.", "The person cannot become a guardian while this is registered: 2 duties. 1 break supervision shift. Remove them under People and Break supervision first."],
    ["PERSON_HAS_STAFF_ROWS", { role: "STUDENT", employments: 0, qualifications: 0, duties: 0, shifts: 2, where: "WATCH" }, "Personen kan inte bli elev medan det här finns registrerat: 2 rastvaktspass. Ta bort dem under Rastvaktsschema först.", "The person cannot become a student while this is registered: 2 break supervision shifts. Remove them under Break supervision first."],
    ["PERSON_RECORDED_TIMPLAN_DECISION", { what: "DECISION", plans: "ONE", names: '"A"' }, 'Personen står som den som registrerade beslutet om den beslutade lokala timplanen "A" och kan inte tas bort. Inaktivera kontot i stället; beslutet behåller sitt namn.', 'This person is recorded as the one who registered the decision on the decided local timplan "A" and cannot be removed. Deactivate the account instead; the decision keeps their name.'],
    ["PERSON_RECORDED_TIMPLAN_DECISION", { what: "SPAN", plans: "NONE", names: "" }, "Personen står som den som registrerade årskurspannet för en beslutad lokal timplan och kan inte tas bort. Inaktivera kontot i stället; beslutet behåller sitt namn.", "This person is recorded as the one who registered the span of grades for a decided local timplan and cannot be removed. Deactivate the account instead; the decision keeps their name."],
    ["PERSON_RECORDED_TIMPLAN_DECISION", { what: "BOTH", plans: "MANY", names: '"A", "B"' }, 'Personen står som den som registrerade beslutet eller årskurspannet för de beslutade lokala timplanerna "A", "B" och kan inte tas bort. Inaktivera kontot i stället; beslutet behåller sitt namn.', 'This person is recorded as the one who registered the decision or the span of grades for the decided local timplans "A", "B" and cannot be removed. Deactivate the account instead; the decision keeps their name.'],
    ["ADDRESS_REQUIRED", { role: "TEACHER" }, "En lärare behöver en e-postadress: det är med den som personen bjuds in och loggar in. Bara elever och vårdnadshavare kan läggas upp utan.", "A teacher needs an email address: it is what the person is invited and signs in with. Only pupils and guardians can be added without one."],
    ["ADDRESS_REQUIRED", { role: "SCHOOL_ADMIN" }, "En administratör behöver en e-postadress: det är med den som personen bjuds in och loggar in. Bara elever och vårdnadshavare kan läggas upp utan.", "An administrator needs an email address: it is what the person is invited and signs in with. Only pupils and guardians can be added without one."],
    ["ADDRESS_REQUIRED", { role: "GUARDIAN" }, "Personen behöver en e-postadress: det är med den som personen bjuds in och loggar in. Bara elever och vårdnadshavare kan läggas upp utan.", "The person needs an email address: it is what the person is invited and signs in with. Only pupils and guardians can be added without one."],
    ["BOARD_FILL_TOO_MANY", { kind: "BRICKS", asked: 200, max: 160 }, "Det är 200 brickor att lägga, och ett förslag rymmer högst 160: Ta in skriver allt i ett steg som måste hinna före tidsgränsen. Fyll en klass eller en årskurs i taget.", "There are 200 lessons to place, and a proposal holds at most 160: Take into the schedule writes everything in one step that has to finish within the time limit. Fill one class or one year at a time."],
    ["BOARD_FILL_TOO_MANY", { kind: "WRITES", asked: 201, max: 180 }, "Det är 201 skrivningar (brickor och flyttade lektioner), och Ta in rymmer högst 180: det måste hinna före tidsgränsen. Ta färre åt gången.", "There are 201 writes (lessons to place and lessons moved), and Take into the schedule holds at most 180: it has to finish within the time limit. Take in fewer at a time."],
    ["HALF_HAS_SUBJECT", { taken: "7A:1 (Slöjd)", count: 1 }, "Det finns redan en post för 7A:1 (Slöjd). Ta bort den eller välj ett annat ämne.", "There is already an entry for 7A:1 (Slöjd). Remove it or choose another subject."],
    ["HALF_HAS_SUBJECT", { taken: "7A:1 (Slöjd), 7A:2 (Slöjd)", count: 2 }, "Det finns redan en post för 7A:1 (Slöjd), 7A:2 (Slöjd). Ta bort dem eller välj andra ämnen.", "There is already an entry for 7A:1 (Slöjd), 7A:2 (Slöjd). Remove them or choose other subjects."],
    ["IMPORT_NO_ROW_FITS_THE_YEAR", { read: 1 }, "Filens enda rad hör inte till läsåret, så ingen version sparades. Förhandsgranska filen för att se vad som saknas.", "The file's only row does not belong to the school year, so no version was saved. Preview the file to see what is missing."],
    ["IMPORT_NO_ROW_FITS_THE_YEAR", { read: 12 }, "Ingen av filens 12 rader hör till läsåret, så ingen version sparades. Förhandsgranska filen för att se vad som saknas.", "None of the file's 12 rows belongs to the school year, so no version was saved. Preview the file to see what is missing."],
    ["IMPORT_UNREADABLE", { format: "UNTIS_GPU" }, "Filen går inte att läsa som Untis-filer (GPU). Kontrollera att den är hel och sparad i det formatet.", "The file cannot be read as Untis files (GPU). Check that it is complete and saved in that format."],
    ["IMPORT_UNREADABLE", { format: "ASC_XML" }, "Filen går inte att läsa som aSc TimeTables (XML). Kontrollera att den är hel och sparad i det formatet.", "The file cannot be read as aSc TimeTables (XML). Check that it is complete and saved in that format."],
    ["IMPORT_UNREADABLE", { format: "TABLE_CSV" }, "Filen går inte att läsa som CSV. Kontrollera att den är hel och sparad i det formatet.", "The file cannot be read as CSV. Check that it is complete and saved in that format."],
    ["IMPORT_UNREADABLE", { format: "TABLE_XLSX" }, "Filen går inte att läsa som Excel. Kontrollera att den är hel och sparad i det formatet.", "The file cannot be read as Excel. Check that it is complete and saved in that format."],
    ["IMPORT_UNREADABLE", { format: "NEW" }, "Filen går inte att läsa som det valda formatet. Kontrollera att den är hel och sparad i det formatet.", "The file cannot be read as the chosen format. Check that it is complete and saved in that format."],
    ["IMPORT_XLSX_UNREADABLE", { reason: "LEGACY_XLS", rows: 20000, columns: 64, chars: 32767 }, "Filen är i det gamla Excel-formatet (.xls), som Rastra inte läser. Öppna den i Excel och välj Spara som > Excel-arbetsbok (.xlsx), eller spara tabellen som CSV.", "The file is in the old Excel format (.xls), which Rastra does not read. Open it in Excel and choose Save as > Excel workbook (.xlsx), or save the table as CSV."],
    ["IMPORT_XLSX_UNREADABLE", { reason: "ENCRYPTED", rows: 20000, columns: 64, chars: 32767 }, "Excel-filen är lösenordsskyddad och kan inte läsas. Ta bort lösenordet i Excel och spara filen igen, eller spara tabellen som CSV.", "The Excel file is password protected and cannot be read. Remove the password in Excel and save the file again, or save the table as CSV."],
    ["IMPORT_XLSX_UNREADABLE", { reason: "TOO_BIG", rows: 20000, columns: 64, chars: 32767 }, "Kalkylbladet är större än det som läses: högst 20000 rader, 64 kolumner och 32767 tecken i en cell.", "The sheet is larger than what is read: at most 20000 rows, 64 columns and 32767 characters in a cell."],
    ["IMPORT_XLSX_UNREADABLE", { reason: "UNREADABLE", rows: 20000, columns: 64, chars: 32767 }, "Filen går inte att läsa som en Excel-arbetsbok (.xlsx). Kontrollera att den inte är för stor, öppna den i Excel, spara den på nytt och försök igen.", "The file cannot be read as an Excel workbook (.xlsx). Check that it is not too large, open it in Excel, save it again and retry."],
    ["MERGE_NOT_THE_SAME", { field: "YEAR", second: "NONE", more: 0 }, "De två lektionerna ligger i olika läsår.", "The two lessons are in different school years."],
    ["MERGE_NOT_THE_SAME", { field: "SUBJECT", second: "NONE", more: 0 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: ämnet. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: the subject. Only the weeks may differ."],
    ["MERGE_NOT_THE_SAME", { field: "CLASS", second: "TIME", more: 0 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: klassen och tiden. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: the class and the time. Only the weeks may differ."],
    ["MERGE_NOT_THE_SAME", { field: "TIME", second: "TEACHER", more: 1 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: tiden, läraren och en sak till. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: the time, the teacher and one more thing. Only the weeks may differ."],
    ["MERGE_NOT_THE_SAME", { field: "TEACHER", second: "ROOM", more: 2 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: läraren, salen och 2 saker till. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: the teacher, the room and 2 more things. Only the weeks may differ."],
    ["MERGE_NOT_THE_SAME", { field: "ROOM", second: "LOCK", more: 0 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: salen och låset. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: the room and the lock. Only the weeks may differ."],
    ["MERGE_NOT_THE_SAME", { field: "LOCK", second: "PARKED", more: 0 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: låset och parkeringen. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: the lock and the parking. Only the weeks may differ."],
    ["MERGE_NOT_THE_SAME", { field: "PARKED", second: "OWNER", more: 0 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: parkeringen och vem som lade dem. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: the parking and who placed them. Only the weeks may differ."],
    ["MERGE_NOT_THE_SAME", { field: "OWNER", second: "EXEMPT", more: 0 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: vem som lade dem och undantagen. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: who placed them and the exemptions. Only the weeks may differ."],
    ["MERGE_NOT_THE_SAME", { field: "EXEMPT", second: "GROUPS", more: 0 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: undantagen och de extra klasserna. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: the exemptions and the extra classes. Only the weeks may differ."],
    ["MERGE_NOT_THE_SAME", { field: "GROUPS", second: "PUPILS", more: 0 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: de extra klasserna och eleverna. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: the extra classes and the pupils. Only the weeks may differ."],
    ["MERGE_NOT_THE_SAME", { field: "PUPILS", second: "NONE", more: 0 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: eleverna. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: the pupils. Only the weeks may differ."],
    ["MERGE_NOT_THE_SAME", { field: "NEW", second: "NEWER", more: 2 }, "De två lektionerna är inte halvor av samma lektion. Det som skiljer: något, något och 2 saker till. Bara veckorna får skilja.", "The two lessons are not halves of the same lesson. What differs: something, something and 2 more things. Only the weeks may differ."],
    ["RESOURCE_IS_LET_OUT", { series: 1 }, "Resursen hyrs ut i 1 serie av externa bokningar. Ta bort den först.", "The resource is let out in 1 series of external bookings. Remove it first."],
    ["RESOURCE_IS_LET_OUT", { series: 3 }, "Resursen hyrs ut i 3 serier av externa bokningar. Ta bort dem först.", "The resource is let out in 3 series of external bookings. Remove them first."],
    ["SCHOOL_PART_OVERLAPS", { named: "YES", name: "Lågstadiet", span: "1–3" }, "Årskurserna ligger redan i skoldelen ”Lågstadiet” (1–3). Två skoldelar i samma skola kan inte ha samma årskurs, så att en klass hör till högst en.", "The years are already in the school part “Lågstadiet” (1–3). Two school parts of one school cannot hold the same year, so that a class belongs to at most one."],
    ["SCHOOL_PART_OVERLAPS", { named: "NO", name: "", span: "" }, "Årskurserna ligger redan i en annan skoldel. Två skoldelar i samma skola kan inte ha samma årskurs, så att en klass hör till högst en.", "The years are already in another school part. Two school parts of one school cannot hold the same year, so that a class belongs to at most one."],
    ["TERM_ADJUSTED_POST_INVALID", { kind: "NEEDS_TWO", className: "", subjects: "" }, "Klassens post i bytets andra ämne ändras bara vid ett byte mellan två ämnen.", "The class's entry in the swap's other subject is changed only in a swap between two subjects."],
    ["TERM_ADJUSTED_POST_INVALID", { kind: "NOT_THE_CLASS", className: "9A", subjects: "Slöjd, Hem- och konsumentkunskap" }, "Posten är inte 9As egen post i Slöjd, Hem- och konsumentkunskap, utöver den som delas.", "The entry is not 9A's own entry in Slöjd, Hem- och konsumentkunskap, besides the one being split."],
    ["FIRST_SCHEDULE_NOT_UNDOABLE", { reason: "NOT_LATEST" }, "Bara läsårets senaste körning kan ångras.", "Only the school year’s latest run can be undone."],
    ["FIRST_SCHEDULE_NOT_UNDOABLE", { reason: "ACTIVE" }, "Körningen går fortfarande. Stoppa den först.", "The run is still going. Stop it first."],
    ["FIRST_SCHEDULE_NOT_UNDOABLE", { reason: "UNDONE" }, "Körningen är redan ångrad.", "The run has already been undone."],
    ["FIRST_SCHEDULE_NOT_UNDOABLE", { reason: "NO_VERSION" }, "Versionen Före första schemat har tagits bort, så körningen går inte att ångra.", "The version Before the first timetable has been removed, so the run cannot be undone."],
    ["FIRST_SCHEDULE_NOT_UNDOABLE", { reason: "OTHERS_WROTE" }, "Schemat har ändrats sedan körningen, så Ångra allt går inte. Versionen Före första schemat finns i Versioner.", "The timetable has changed since the run, so Undo everything is not possible. The version Before the first timetable is under Versions."],
    ["FIRST_SCHEDULE_NOT_UNDOABLE", { reason: "MOVED_ON" }, "Körningen har ändrats sedan du tryckte. Läs om och försök igen.", "The run has changed since you pressed. Reload and try again."],
    ["FIRST_SCHEDULE_NOT_UNDOABLE", { reason: "SOMETHING_NEW" }, "Ångra allt går inte för den här körningen.", "This run cannot be undone."],
    ["TEACHER_HANDOVER_NOT_UNDOABLE", { reason: "UNDONE" }, "Överlämningen är redan ångrad.", "The handover has already been undone."],
    ["TEACHER_HANDOVER_NOT_UNDOABLE", { reason: "ACTIVE" }, "Överlämningen pågår. Stoppa den först.", "The handover is running. Stop it first."],
    ["TEACHER_HANDOVER_NOT_UNDOABLE", { reason: "NOTHING_WRITTEN" }, "Överlämningen har inte skrivit något att ångra.", "The handover has written nothing to undo."],
    ["TEACHER_HANDOVER_NOT_UNDOABLE", { reason: "TOO_LATE" }, "Det har gått mer än 30 dagar sedan överlämningen blev klar, och datumet har passerat.", "More than 30 days have passed since the handover finished, and its date has passed."],
    ["TEACHER_HANDOVER_NOT_UNDOABLE", { reason: "MOVED_ON" }, "Överlämningen har ändrats sedan du tryckte. Läs om sidan och försök igen.", "The handover has changed since you pressed. Reload the page and try again."],
    ["TEACHER_HANDOVER_PERSON_GONE", { who: "FROM" }, "Den lärare som slutar finns inte kvar som aktiv lärare, så körningen kan inte gå vidare.", "The teacher who is leaving is no longer an active teacher, so the run cannot go on."],
    ["TEACHER_HANDOVER_PERSON_GONE", { who: "TO" }, "Efterträdaren finns inte kvar som aktiv lärare, så körningen kan inte gå vidare.", "The successor is no longer an active teacher, so the run cannot go on."],
    ["GROUP_PUPIL_NOT_STARTED", { count: 1, date: "2027-08-16" }, "Eleven börjar den 2027-08-16. Undervisningsgrupper väljs från startdagen.", "The student starts on 2027-08-16. Teaching groups are chosen from the first day."],
    ["GROUP_PUPIL_NOT_STARTED", { count: 3, date: "2027-08-16" }, "3 av eleverna har inte börjat än, den första börjar den 2027-08-16. Undervisningsgrupper väljs från startdagen.", "3 of the students have not started yet, the first on 2027-08-16. Teaching groups are chosen from the first day."],
    ["PUPIL_CHANGE_START_IN_TEACHING_GROUPS", { count: 1 }, "Eleven går redan i 1 undervisningsgrupp i år. Ta bort eleven ur gruppen innan en startdag planeras.", "The student is already in 1 teaching group this school year. Remove the student from it before planning a first day."],
    ["PUPIL_CHANGE_START_IN_TEACHING_GROUPS", { count: 2 }, "Eleven går redan i 2 undervisningsgrupper i år. Ta bort eleven ur grupperna innan en startdag planeras.", "The student is already in 2 teaching groups this school year. Remove the student from them before planning a first day."],
  ];

  it.each(CASES)("%s %j", (code, params, sv, en) => {
    const error = apiError(400, "Gatewayens egen mening.", code, params);
    expect(apiErrorText(error, swedish)).toBe(sv);
    expect(apiErrorText(error, english)).toBe(en);
  });

  it("says every branch of a select in the two languages: a token the gateway could send and the web has no word for is not in the table above", () => {
    expect([...new Set(CASES.map(([code]) => code))].sort()).toEqual(
      CODES.filter((code) => SELECTING.has(code) && !["MASTER_LESSON_REFUSED", "LESSON_LOG_TOO_LONG", "SWAP_BREAKS_BOARD_RULE", "SCHEDULE_BUSY", "EXAM_WINDOW", "TOO_MANY_REQUESTS"].includes(code)).sort(),
    );
  });
});

/** A calendar of lov refuses one row of its list, and says which by its name (school-breaks.service.ts). */
describe("a refusal of one lov in a list", () => {
  it("puts the lov's name in front of the catalogue's sentence", () => {
    const error = apiError(400, "breaks[2]: startDate must fall inside the academic year.", "DATE_OUTSIDE_ACADEMIC_YEAR", { field: "startDate", start: "2026-08-17", end: "2027-06-11", breakName: "Höstlov" });
    expect(apiErrorText(error, swedish)).toBe("Höstlov: Startdatumet måste ligga inom läsåret (2026-08-17 – 2027-06-11).");
    expect(apiErrorText(error, english)).toBe("Höstlov: The start date must fall inside the school year (2026-08-17 – 2027-06-11).");
  });

  it("puts it in front of the sentence of a refusal the gateway keeps in its own words, too: the gateway's detail already says the row", () => {
    const uncoded = apiError(400, "breaks[2]: någonting.", "NOTHING_LIKE_IT", { breakName: "Höstlov" });
    expect(apiErrorText(uncoded, swedish)).toBe("breaks[2]: någonting.");
  });

  it("is not fooled by a breakName that is not a string", () => {
    const error = apiError(400, "x", "DATE_OUTSIDE_ACADEMIC_YEAR", { field: "endDate", start: "a", end: "b", breakName: 7 });
    expect(apiErrorText(error, swedish)).toBe("Slutdatumet måste ligga inom läsåret (a – b).");
  });
});

/** An import that finds a post of its file gone when it writes (g732): the web says that nothing was saved, as the gateway's own sentence does, and not the general sentence of a post that is not in the year. */
describe("an import whose timplanspost was removed meanwhile", () => {
  const gone = apiError(404, "En timplanspost som filen ändrar har tagits bort av någon annan under tiden. Inget sparades.", "IMPORT_TEACHING_POST_GONE");
  const elsewhere = apiError(404, "Timplansposten finns inte.", "TEACHING_POST_NOT_FOUND");

  it("says that nothing was saved and to read the file in again, in both languages", () => {
    expect(apiErrorText(gone, swedish)).toMatch(/Inget sparades\. Läs in filen igen\./);
    expect(apiErrorText(gone, english)).toMatch(/Nothing was saved\. Read the file in again\./);
  });

  it("is not the sentence of a post that is not in the year", () => {
    expect(apiErrorText(gone, swedish)).not.toBe(apiErrorText(elsewhere, swedish));
    expect(apiErrorText(gone, english)).not.toBe(apiErrorText(elsewhere, english));
  });

  it("calls the post a curriculum entry in English, as the navigation does (a teaching post is a tjänst)", () => {
    expect(apiErrorText(gone, english)).toMatch(/curriculum entry/);
    expect(apiErrorText(gone, english)).not.toMatch(/teaching post/i);
  });
});
