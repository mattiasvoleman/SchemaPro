import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import * as problems from './problems';
import { pristine } from '../../test/utils/pristine-source';

/**
 * The K2 codes (src/common/problems.ts) at the places that throw them, read as source (granskning av #724).
 *
 * The filter forwards a thrower's `code` and FLAT `params` and nothing else, and it drops the whole `params` member when one value is an object or an array (http-exception.filter.ts safeParams).
 * A unit spec reads `getResponse()` and sees whatever the thrower wrote, so a nested `params` passes every spec and arrives at the page as no params at all; only an e2e row through the real filter shows it,
 * and K2 has two such rows for 121 sites. This holds the shape at every site: the params of each code are what the web's PROBLEM_CODES table says the sentence takes (PARAMS_OF, and nothing for
 * the rest), flat: plain literals, names and expressions, never an object or a list, and the reason of REQUEST_NOT_VALID is a short upper-case token.
 */
const SRC = pristine(join(__dirname, '..'));
const SAFE_PARAM_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const REASON_TOKEN = /^[A-Z][A-Z0-9_]{2,39}$/;
const PARAMS_OF: Readonly<Record<string, readonly string[]>> = {
  COMING_DATE_OUTSIDE_YEAR: ['start', 'end'],
  COMING_DATE_PAST: ['today'],
  COMING_DETAILS_TOO_LONG: ['max'],
  COMING_TITLE_INVALID: ['max'],
  LESSON_LOG_DUE_BEFORE_LESSON: ['date'],
  ABSENCE_REPORT_TOO_LONG: ['max'],
  ACADEMIC_YEAR_ENDS_TOO_LATE: ['name', 'date'], ACADEMIC_YEAR_STARTS_TOO_EARLY: ['name', 'date'],
  DAY_MOVE_NOT_SCHEDULED: ['status'], DAY_MOVE_RULES: ['rules'], EXTRA_LESSON_RULES: ['rules'],
  TEACHER_HANDOVER_DATE_AFTER_YEAR: ['end'],
  TEACHER_HANDOVER_LATER_HANDOVER: ['group', 'subject', 'date'],
  TEACHER_HANDOVER_NOT_UNDOABLE: ['reason'],
  TEACHER_HANDOVER_PERSON_GONE: ['who'],
  TEACHER_HANDOVER_TAKEN_OVER_LATER: ['posts'],
  ACADEMIC_YEAR_STRANDS_ROWS: ['requirements', 'breaks', 'duties', 'periods', 'shifts', 'start', 'end'], BLOCK_NAME_INVALID: ['max'], BLOCK_PLACEMENT_TWO_ROOMS: ['row'],
  BLOCK_POSTS_OTHER_YEAR: ['names'], BLOCK_POSTS_UNKNOWN: ['count'], CAREER_SHARES_ABOVE_WHOLE: ['first', 'lecturer'], CLOCK_OFF_GRID: ['which', 'slot', 'example', 'next'],
  CLOCK_OUT_OF_DAY: ['field'], CLOCK_WHOLE_MINUTES: ['which', 'slot'], CONSTRAINT_RESOURCE_MISMATCH: ['resourceType'], DATE_INVALID: ['value', 'kind'],
  DATE_OUTSIDE_ACADEMIC_YEAR: ['field', 'start', 'end'], DUTY_DATE_OUTSIDE_YEAR: ['field', 'value', 'start', 'end'],
  DUTY_SLOTS_OVERLAP: ['row', 'day', 'start', 'end', 'otherStart', 'otherEnd'], DUTY_TIMES_REVERSED: ['field', 'start', 'end'],
  DUTY_TIME_OFF_GRID: ['field', 'value', 'slot', 'below', 'above'], EMPLOYMENT_FROM_OUTSIDE_YEAR: ['value', 'start', 'end'], EMPLOYMENT_PERIOD_NO_MONDAY: ['from', 'to'],
  EMPLOYMENT_TO_OUTSIDE_YEAR: ['value', 'start', 'end'], FIELD_WHOLE_MINUTES: ['field'], GRADES_REVERSED: ['min', 'max'], HALF_CO_TEACHER_IS_TEACHER: ['post', 'row'],
  IMPORT_NO_ROW_FITS_THE_YEAR: ['read', 'unreadable'], IMPORT_NUL_CHARACTER: ['rows', 'last', 'count', 'more', 'source'], IMPORT_PERSONAL_NUMBER: ['rows', 'last', 'count', 'more', 'source'], IMPORT_TIMPLAN_TOO_LARGE: ['name', 'after', 'max'],
  LANGUAGE_GRADE_OTHER_PLAN: ['row', 'grade'], LANGUAGE_GROUP_NOT_TEACHING: ['row'], LANGUAGE_GROUP_TAKEN: ['row', 'group', 'subject', 'grade'], LANGUAGE_NOT_M2: ['row', 'subject'],
  LANGUAGE_WITHOUT_TIME: ['row', 'subject', 'grade'], LESSON_LENGTH_OFF_GRID: ['minutes', 'slot', 'below', 'above'], LOAD_HORIZON_UNKNOWN: ['value'],
  LOAD_PERIOD_OUTSIDE_YEAR: ['start', 'end'], LOCAL_TIMPLAN_NAME_TAKEN: ['known', 'name'], LUNCH_CLOCK_OUT_OF_DAY: ['which'], LUNCH_LENGTH_OFF_GRID: ['slot'],
  LUNCH_WINDOW_TOO_SHORT: ['width', 'lunch'], MASS_EDIT_TOO_MANY: ['max'], MASS_LOCK_TOO_LARGE: ['lessons', 'units', 'max'], NATIONAL_CODE_UNKNOWN: ['value'], OVERRIDE_TWICE: ['row'],
  OVERRIDE_WITHOUT_POST: ['count'], PERIOD_ENDS_BEFORE_START: ['to', 'from'], PERSON_HAS_GUARDIAN_LINKS: ['links'], PERSON_HAS_STAFF_ROWS: ['role', 'employments', 'qualifications', 'duties', 'shifts', 'where'],
  PERSON_RECORDED_TIMPLAN_DECISION: ['what', 'plans', 'names'], QUALIFICATION_ENDS_BEFORE_START: ['row', 'to', 'from'], QUALIFICATION_GRADES_REVERSED: ['row', 'min', 'max'],
  QUALIFICATION_SUBJECT_TWICE: ['row', 'first'], RANGE_TOO_LONG: ['max'], REDUCTION_ABOVE_EMPLOYMENT: ['reduction', 'employment'], REGULATED_HOURS_ABOVE_ANNUAL: ['regulated', 'annual'],
  REQUEST_NOT_VALID: ['reason'], RESOURCE_QUANTITY_HELD: ['held'], RESOURCE_QUANTITY_SHORT: ['quantity'], RESOURCE_TYPE_IN_USE: ['count'], ROOM_HAS_PLACEMENTS: ['shown', 'more', 'count'],
  ROOM_LOCK_GRADES: ['names', 'from', 'to'], ROOM_MOVE_LESSON_HELD: ['state'], ROOM_SOLE_LOCK: ['subjects', 'known'], ROOM_TYPE_IN_USE: ['rooms', 'subjects'], SCOPE_ABOVE_EDGE: ['edge'],
  SCOPE_DAY_IN_FUTURE: ['today'], SCOPE_DAY_OUTSIDE_YEAR: ['from', 'to'], SHARE_MINUTES_REQUIRED: ['row'], SHIFT_DATE_OUTSIDE_YEAR: ['field', 'value', 'start', 'end'],
  SHIFT_ENDS_BEFORE_START: ['end', 'start'], SHIFT_NO_SUCH_WEEKDAY: ['day', 'from', 'to'], SIGNATURE_TAKEN: ['signature'], SPAN_OUTSIDE_VERSION: ['from', 'to', 'version', 'first', 'last'],
  STAFF_RECORD_NEEDS_TEACHER: ['what'], STUDENTS_NOT_ACTIVE: ['count'], TIME_INVALID: ['value'], TIMPLAN_ENTRY_TWICE: ['row', 'grade', 'first'],
  TIMPLAN_GRADE_TWICE: ['row', 'grade', 'first'], TIMPLAN_VERSION_OTHER_SCHOOL_FORM: ['version', 'ofForm', 'planForm'], TOO_MANY_REQUESTS: ['seconds'], VALID_TO_BEFORE_FROM: ['to', 'from'],
  ADDRESS_REQUIRED: ['role'], ADULT_DATE_OUT_OF_RANGE: ['earliest', 'latest'], BOARD_FILL_TIMED_OUT: ['lessons', 'seconds'], BOARD_FILL_TOO_MANY: ['asked', 'max', 'kind'],
  HALF_HAS_SUBJECT: ['taken', 'count'], IMPORT_PERIODS_UNREADABLE: ['line', 'text'], IMPORT_UNREADABLE: ['format'], IMPORT_XLSX_UNREADABLE: ['reason', 'rows', 'columns', 'chars'],
  MERGE_NOT_THE_SAME: ['field', 'second', 'more', 'fields'], RESOURCE_IS_LET_OUT: ['series'], SCHOOL_PART_OVERLAPS: ['named', 'name', 'span'], SPLIT_BLOCK: ['block'],
  TERM_ADJUSTED_POST_INVALID: ['kind', 'className', 'subjects'],
};

const CODES: Record<string, string> = Object.fromEntries(Object.entries(problems) as Array<[string, string]>);

/**
 * How many throws say each code, at the very least (K2 as reviewed). A code that is dropped from a throw leaves the page on the thrower's English, and no other test fails: the web's contract test is
 * satisfied by any mention of the name (ROOM_NOT_FOUND is also a frame reason in class-teacher.types.ts), and the unit specs read `message`. A site added later may raise a number here.
 */
const AT_LEAST: Readonly<Record<string, number>> = {
  // Kommande (20270419090000).
  COMING_DATE_INVALID: 2, COMING_DATE_OUTSIDE_YEAR: 1, COMING_DATE_PAST: 1, COMING_DELETE_TOO_LATE: 1, COMING_DETAILS_TOO_LONG: 1, COMING_RANGE_INVALID: 1, COMING_TASK_NOT_FOUND: 1,
  COMING_TASK_NOT_YOURS: 1, COMING_TASK_STALE: 1, COMING_TITLE_INVALID: 1, LESSON_LOG_DUE_BEFORE_LESSON: 1, LESSON_LOG_DUE_INVALID: 1, LESSON_LOG_DUE_WITHOUT_HOMEWORK: 1,
  ABSENCE_ALREADY_REPORTED: 1, ABSENCE_ONLY_REPORTER: 1, ABSENCE_PUPIL_IS_OF_AGE: 1, ABSENCE_REPORT_NOT_FOUND: 1, ABSENCE_REPORT_NO_SCHOOL_DAY: 1, ABSENCE_REPORT_PAST: 1, ABSENCE_REPORT_TOO_LONG: 1, ACADEMIC_YEAR_ENDS_TOO_LATE: 1, ACADEMIC_YEAR_NOT_FOUND: 48, ACADEMIC_YEAR_STARTS_TOO_EARLY: 1, ACADEMIC_YEAR_STRANDS_ROWS: 1,
  ACCESS_DENIED: 2, ACTION_NOT_FOUND: 1, ACTION_NOT_PERMITTED: 1, ACTIVITY_NOT_FOUND: 1, API_KEY_INVALID: 2, API_KEY_LACKS_SCOPE: 1, API_KEY_MISSING: 2, ATTENDANCE_NOT_ON_ROSTER: 1,
  ATTENDANCE_NOT_YOUR_LESSON: 1, AUTH_TOKEN_INVALID: 1, BLOCK_NAME_INVALID: 1, BLOCK_NOT_FOUND: 3, BLOCK_PLACEMENT_TWO_ROOMS: 1, BLOCK_POSTS_OTHER_YEAR: 1, BLOCK_POSTS_UNKNOWN: 1,
  BOOKING_ALREADY_DECIDED: 4, BOOKING_ONLY_BOOKER: 2, CALENDAR_LESSON_COMPLETED: 2, CALENDAR_LESSON_NOT_CANCELLED: 1, CALENDAR_LESSON_NOT_SCHEDULED: 1, CALL_HOME_NOT_YOURS: 1, CANCELLATION_NOT_FOUND: 1,
  CAREER_SHARES_ABOVE_WHOLE: 1, CHANGE_LESSON_CANNOT_MOVE: 1, CHANGE_LESSON_CHANGED: 1, CHANGE_LESSON_GONE: 1, CHANGE_TIME_TAKEN: 1, CLOCK_OFF_GRID: 2, CLOCK_OUT_OF_DAY: 1,
  CLOCK_WHOLE_MINUTES: 2, CONSTRAINT_RESOURCE_MISMATCH: 1, COVERAGE_PLANNED_ADMIN_ONLY: 1, COVER_AVAILABILITY_NOT_FOUND: 1, COVER_POOL_MEMBER_NOT_FOUND: 1, COVER_REASON_NOT_FOUND: 1,
  DATE_INVALID: 2, DATE_OUTSIDE_ACADEMIC_YEAR: 2, DATE_RANGE_ORDER: 6, DRAFT_RANGE_OUTSIDE: 1, DUTIES_OWN_ONLY: 1, DUTY_DATE_OUTSIDE_YEAR: 1, DUTY_SLOTS_OVERLAP: 1, DUTY_TIMES_REVERSED: 1,
  DUTY_TIME_OFF_GRID: 1, EMPLOYMENT_FROM_OUTSIDE_YEAR: 1, EMPLOYMENT_NOT_FOUND: 1, EMPLOYMENT_PERIOD_NOT_FOUND: 1, EMPLOYMENT_PERIOD_NO_MONDAY: 1, EMPLOYMENT_TO_OUTSIDE_YEAR: 1,
  EXEMPT_NEEDS_LOCK: 2, EXEMPT_NOT_FOR_PLACED: 1, EXEMPT_NOT_FOR_TRAY: 1, EXTERNAL_BOOKING_ALREADY_CANCELLED: 1, EXTERNAL_BOOKING_DAY_ALREADY_CANCELLED: 1,
  EXTERNAL_BOOKING_DAY_NOT_FOUND: 1, EXTERNAL_BOOKING_NOT_FOUND: 5, FAMILY_NOT_GUARDIAN: 1, FAMILY_PUPIL_INACTIVE: 1, FAMILY_PUPIL_NOT_OF_AGE: 1, FAMILY_ROLE_CANNOT_REPORT: 1, FAMILY_STUDENT_ONLY_SELF: 1, FIELD_WHOLE_MINUTES: 3,
  FRAME_TIME_NOT_FOUND: 1, GRADES_REVERSED: 2, GUARDIAN_LINK_NOT_FOUND: 1, HALF_CO_TEACHER_IS_TEACHER: 1, IMPORT_NUL_CHARACTER: 1, IMPORT_PERSONAL_NUMBER: 1, IMPORT_TEACHING_POST_GONE: 1, IMPORT_TIMPLAN_TOO_LARGE: 1,
  INVITATIONS_NOT_CONFIGURED: 2, INVITATION_EMAIL_FAILED: 3, LANGUAGE_GRADE_OTHER_PLAN: 1, LANGUAGE_GROUP_NOT_TEACHING: 1, LANGUAGE_GROUP_TAKEN: 1, LANGUAGE_NOT_M2: 1,
  LANGUAGE_WITHOUT_TIME: 1, LEAVE_PUPIL_INACTIVE: 1, LEAVE_REQUEST_NOT_FOUND: 2, LESSON_LENGTH_OFF_GRID: 1, LESSON_NOT_FOUND: 27, LOAD_HORIZON_UNKNOWN: 1, LOAD_PERIOD_OUTSIDE_YEAR: 1, LOCAL_TIMPLAN_NAME_TAKEN: 1,
  LOCAL_TIMPLAN_NOT_FOUND: 4, LUNCH_CLOCK_OUT_OF_DAY: 1, LUNCH_LENGTH_OFF_GRID: 1, LUNCH_SERVING_NOT_FOUND: 1, LUNCH_SITTING_NOT_FOUND: 2, LUNCH_WINDOW_TOO_SHORT: 2, MASS_EDIT_TOO_MANY: 5,
  MASS_LOCK_TOO_LARGE: 1, NATIONAL_CODE_UNKNOWN: 1, NATIONAL_TIMPLAN_NOT_FOUND: 1, NO_MASTER_TIMETABLE: 1, NO_SCHOOL_ON_ACCOUNT: 1, NO_USER_ON_ACCOUNT: 6, OPTIMIZATION_JOB_NOT_FOUND: 1,
  OVERRIDE_LANGUAGE_BLOCK: 1, OVERRIDE_TWICE: 1, OVERRIDE_WITHOUT_POST: 1, OWN_DISTRIBUTION_REQUIRED: 1, PERIOD_ENDS_BEFORE_START: 1, PERSON_HAS_GUARDIAN_LINKS: 1, PERSON_HAS_STAFF_ROWS: 1,
  PERSON_RECORDED_TIMPLAN_DECISION: 1, PUBLIC_LINK_NOT_FOUND: 1, PUBLIC_SCHEDULE_NOT_FOUND: 1, QUALIFICATION_ENDS_BEFORE_START: 1, QUALIFICATION_GRADES_REVERSED: 1,
  QUALIFICATION_SUBJECT_TWICE: 1, RANGE_TOO_LONG: 3, RAST_NOT_FOUND: 1, REDUCTION_ABOVE_EMPLOYMENT: 2, REGULATED_HOURS_ABOVE_ANNUAL: 1, REQUEST_NOT_VALID: 91, RESOURCE_BOOKING_NOT_FOUND: 4,
  RESOURCE_QUANTITY_HELD: 1, RESOURCE_QUANTITY_SHORT: 2, RESOURCE_TYPE_IN_USE: 1, ROOM_BOOKED_AT_TIME: 1, ROOM_HAS_PLACEMENTS: 1, ROOM_HELD_BY_BOOKING: 1, ROOM_LOCK_GRADES: 1,
  ROOM_MOVE_LESSON_HELD: 1, ROOM_MOVE_LESSON_OUTSIDE_YEAR: 1, ROOM_MOVE_LESSON_TWICE: 1, ROOM_MOVE_SAME_ROOM: 1, ROOM_NOT_FOUND: 4, ROOM_RULE_NOT_FOUND: 1, ROOM_SOLE_LOCK: 1,
  ROOM_TAKEN_BY_LESSON: 1, ROOM_TYPE_IN_USE: 1, ROOM_USED_BY_LESSON: 1, ROSTERS_STAFF_ONLY: 1, SCHEDULE_VERSION_NOT_FOUND: 5, SCHOOL_CONTEXT_MISSING: 1, SCHOOL_EXPORT_NOT_FOUND: 2,
  SCOPE_ABOVE_EDGE: 1, SCOPE_DAY_IN_FUTURE: 1, SCOPE_DAY_OUTSIDE_YEAR: 1, SHARE_MINUTES_REQUIRED: 1, SHIFT_DATE_OUTSIDE_YEAR: 1, SHIFT_ENDS_BEFORE_START: 1, SHIFT_NO_SUCH_WEEKDAY: 1,
  SIGNATURE_TAKEN: 1, SPAN_OUTSIDE_VERSION: 1, STAFFING_REQUIREMENT_OUTSIDE_YEAR: 1, STAFFING_REQUIREMENT_TWICE: 1, STAFFING_TEACHER_NOT_STAFF: 1, STAFFING_TEACHER_NULL_OUTSIDE_UNDO: 1,
  STAFFING_TEACHER_UNCHANGED: 1, STAFF_RECORD_NEEDS_TEACHER: 1, STUDENTS_NOT_ACTIVE: 1, STUDENT_GROUP_NOT_FOUND: 10, STUDENT_NOT_FOUND: 3, SUBJECT_ACCESS_PERSON_NOT_FOUND: 1,
  SUBJECT_EXPORT_TOO_LARGE: 1, SUBJECT_NOT_FOUND: 8, SUBSTITUTE_NOT_ACTIVE_TEACHER: 1, SUGGESTION_RUN_NOT_FOUND: 1, TEACHER_ABSENCE_NOT_FOUND: 1, TEACHER_NOT_FOUND: 3,
  TEACHER_WORK_RULES_OWN_ONLY: 1, TEACHING_POST_NOT_FOUND: 5, TIME_INVALID: 1, TIME_ORDER: 5, TIMPLAN_ENTRY_TWICE: 1, TIMPLAN_GRADE_TWICE: 1, TIMPLAN_VERSION_NUMBERING_CHANGED: 1,
  TIMPLAN_VERSION_OTHER_SCHOOL_FORM: 1, TOO_MANY_REQUESTS: 5, UNKNOWN_FORMAT: 2, VALID_TO_BEFORE_FROM: 2, VERSION_NAME_INVALID: 2, VERSION_SNAPSHOT_INVALID: 9,
  // K2d: the codes that got a sentence of their own in the web.
  ADDRESS_CHANGED_WHILE_INVITING: 1, ADDRESS_OF_AN_INVITED_PERSON: 1, ADDRESS_REQUIRED: 1, ADULT_DATE_OUT_OF_RANGE: 1, BLOCK_HAS_NO_POSTS: 1, BOARD_FILL_TIMED_OUT: 1,
  BOARD_FILL_TOO_MANY: 2, CREDIT_NAME_INVALID: 1, DECISION_NOT_YOURS: 1, EXTERNAL_BOOKING_RULE_NO_DAYS: 1, HALF_HAS_SUBJECT: 1, HALF_NAMES_NOT_TWO: 1, IMPORT_NO_ROW_FITS_THE_YEAR: 1, IMPORT_PERIODS_UNREADABLE: 1,
  IMPORT_UNREADABLE: 1, IMPORT_XLSX_UNREADABLE: 1, INVITATION_RATE_LIMITED: 1, MEAL_LETTER_NEEDS_ADDRESS_AND_HOUR: 1, MERGE_NOT_THE_SAME: 2, PERSON_HAS_NO_ADDRESS: 1,
  RESOURCE_IS_LET_OUT: 1, ROOM_GRADES_ORDER: 1, SCHOOL_PART_OVERLAPS: 1, SPLIT_BLOCK: 1, SPLIT_PARKED: 1, TEACHER_HANDOVER_DATE_AFTER_YEAR: 1, TEACHER_HANDOVER_LESSON_ON_POST: 1, TEACHER_HANDOVER_SAME_TEACHER: 1, TEACHER_HANDOVER_ACTIVE: 1, TEACHER_HANDOVER_CANNOT_RUN: 1, TEACHER_HANDOVER_CHANGED: 1, TEACHER_HANDOVER_GENERATE_RUNNING: 1, TEACHER_HANDOVER_LATER_HANDOVER: 1, TEACHER_HANDOVER_NOTHING_CHOSEN: 1, TEACHER_HANDOVER_NOT_ACTIVE: 1, TEACHER_HANDOVER_NOT_CONTINUABLE: 1, TEACHER_HANDOVER_NOT_FOUND: 1, TEACHER_HANDOVER_NOT_UNDOABLE: 1, TEACHER_HANDOVER_OTHER_YEAR: 1, TEACHER_HANDOVER_PERSON_GONE: 1, TEACHER_HANDOVER_TAKEN_OVER_LATER: 1, TEACHER_HANDOVER_SELECTION_UNKNOWN: 1, TEACHER_HANDOVER_SUCCESSOR_NOT_TEACHER: 1, TEACHER_TWICE_ON_POST: 4, TERM_ADJUSTED_POST_INVALID: 1, TEXT_HAS_NUL_CHARACTER: 1,
  TIMPLAN_NO_GRADE_0_IN_TEN_YEAR_YEAR: 1, WORK_RULES_TEACHERS_ONLY: 1,
  // V1b: Flytta lektionen.
  DAY_MOVE_ACTIVITY: 1, DAY_MOVE_CHANGED: 1, DAY_MOVE_COVER_REQUEST: 1, DAY_MOVE_END_BEFORE_START: 1, DAY_MOVE_NOTHING_CHANGES: 1, DAY_MOVE_NOT_A_SCHOOL_DAY: 1, DAY_MOVE_MOVED_SINCE: 1, DAY_MOVE_OUTSIDE_YEAR: 1,
  DAY_MOVE_NOT_SCHEDULED: 1, DAY_MOVE_OTHER_WEEK: 1, DAY_MOVE_PUPIL_MOVED: 1, DAY_MOVE_RULES: 1, DAY_MOVE_STARTED: 1, DAY_MOVE_TIME_TAKEN: 1,
  // G6: an extra lesson on one date.
  EXTRA_LESSON_BEGUN: 1, EXTRA_LESSON_HAS_RECORDS: 1, EXTRA_LESSON_NOT_ADDED: 1, EXTRA_LESSON_NOT_A_SCHOOL_DAY: 1, EXTRA_LESSON_NOT_PUBLISHED: 1,
  EXTRA_LESSON_OUTSIDE_YEAR: 1, EXTRA_LESSON_RULES: 1, EXTRA_LESSON_STARTED: 1, EXTRA_LESSON_TIME_TAKEN: 1,
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '__fixtures__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(?:spec|e2e-spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}

interface Site {
  file: string;
  line: number;
  code: string;
  params: ts.ObjectLiteralExpression | undefined;
  hasMessage: boolean;
}

const SITES: Site[] = sources(SRC).flatMap((file) => {
  const text = readFileSync(file, 'utf8');
  // The codes are imported from `common/problems` or, inside src/common, from `./problems` and `../problems`.
  if (!/from '[^']*problems';/.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Site[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && /Exception$/.test(node.expression.getText()) && node.arguments?.[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
      const body = node.arguments[0];
      const property = (name: string) => body.properties.find((candidate): candidate is ts.PropertyAssignment => ts.isPropertyAssignment(candidate) && candidate.name.getText() === name);
      const code = property('code');
      if (code && ts.isIdentifier(code.initializer) && code.initializer.text in CODES) {
        const params = property('params');
        found.push({
          file: file.slice(SRC.length + 1),
          line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          code: code.initializer.text,
          params: params && ts.isObjectLiteralExpression(params.initializer) ? params.initializer : undefined,
          hasMessage: property('message') !== undefined,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
});

describe('the K2 codes at the sites that throw them', () => {
  it('finds the sites (a code that nothing throws is a sentence nobody reads)', () => {
    expect(SITES.length).toBeGreaterThanOrEqual(120);
    const thrown = new Set(SITES.map((site) => site.code));
    expect(Object.keys(CODES).filter((name) => !thrown.has(name))).toEqual([]);
  });

  it('keeps every site of every code', () => {
    const counted: Record<string, number> = {};
    for (const site of SITES) counted[site.code] = (counted[site.code] ?? 0) + 1;
    expect(Object.keys(AT_LEAST).sort()).toEqual(Object.keys(CODES).sort());
    expect(Object.entries(AT_LEAST).filter(([name, least]) => (counted[name] ?? 0) < least)).toEqual([]);
  });

  it('names every code by its own text, which is what the filter sends and the web looks up', () => {
    expect(Object.entries(CODES).filter(([name, value]) => name !== value)).toEqual([]);
  });

  it.each(SITES.map((site) => [`${site.file}:${site.line} ${site.code}`, site] as const))('%s: a message, and params only as the catalogue sentence takes them, flat', (_where, site) => {
    expect(site.hasMessage).toBe(true);
    const wanted = PARAMS_OF[site.code] ?? [];
    if (wanted.length === 0) {
      expect(site.params).toBeUndefined();
      return;
    }
    expect(site.params).toBeDefined();
    const keys = site.params!.properties.map((property) => (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property) ? property.name.getText() : '...'));
    expect(keys).toEqual(wanted);
    for (const property of site.params!.properties) {
      expect(ts.isShorthandPropertyAssignment(property) || (ts.isPropertyAssignment(property) && !ts.isObjectLiteralExpression(property.initializer) && !ts.isArrayLiteralExpression(property.initializer))).toBe(true);
      expect(SAFE_PARAM_KEY.test(property.name!.getText())).toBe(true);
    }
    if (site.code === 'REQUEST_NOT_VALID') {
      const reason = site.params!.properties[0] as ts.PropertyAssignment;
      expect(ts.isStringLiteral(reason.initializer) && REASON_TOKEN.test(reason.initializer.text)).toBe(true);
    }
  });
});

/**
 * ENGINE_UNAVAILABLE is named in src/optimization/run-failure.ts, not here, so the specs above do not count its sites: nine places answer the engine's 502 and 503 with it (K2b), and
 * a run that failed stores the same code by the status. A site that loses its `code` is read by the web as a log's English (a 5xx), not as the sentence for the code.
 */
describe('ENGINE_UNAVAILABLE at the sites that answer for the engine (502, 503)', () => {
  const ENGINE_SITES = sources(SRC).flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    if (!text.includes('ENGINE_UNAVAILABLE_CODE')) return [];
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const found: Array<{ file: string; hasMessage: boolean }> = [];
    const visit = (node: ts.Node): void => {
      if (ts.isNewExpression(node) && /Exception$/.test(node.expression.getText()) && node.arguments?.[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
        const body = node.arguments[0];
        const property = (name: string) => body.properties.find((candidate): candidate is ts.PropertyAssignment => ts.isPropertyAssignment(candidate) && candidate.name.getText() === name);
        const code = property('code');
        if (code && ts.isIdentifier(code.initializer) && code.initializer.text === 'ENGINE_UNAVAILABLE_CODE') {
          found.push({ file: file.slice(SRC.length + 1), hasMessage: property('message') !== undefined });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  });

  it('keeps all nine sites, each with its sentence', () => {
    expect(ENGINE_SITES.length).toBeGreaterThanOrEqual(9);
    expect(ENGINE_SITES.filter((site) => !site.hasMessage)).toEqual([]);
  });

  it('is the code the stored run uses and the web has a sentence for', () => {
    expect(readFileSync(join(SRC, 'optimization', 'run-failure.ts'), 'utf8')).toContain("export const ENGINE_UNAVAILABLE_CODE = 'ENGINE_UNAVAILABLE';");
    expect(readFileSync(join(SRC, '..', 'web', 'lib', 'problem-codes.ts'), 'utf8')).toMatch(/^ {2}ENGINE_UNAVAILABLE: \[\],$/m);
  });
});
