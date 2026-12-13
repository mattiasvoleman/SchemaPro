import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import * as problems from './problems';

/**
 * The K2 codes (src/common/problems.ts) at the places that throw them, read as source (granskning av #724).
 *
 * The filter forwards a thrower's `code` and FLAT `params` and nothing else, and it drops the whole `params` member when one value is an object or an array (http-exception.filter.ts safeParams).
 * A unit spec reads `getResponse()` and sees whatever the thrower wrote, so a nested `params` passes every spec and arrives at the page as no params at all; only an e2e row through the real filter shows it,
 * and K2 has two such rows for 121 sites. This holds the shape at every site: the params of each code are what the web's PROBLEM_CODES table says the sentence takes (`max` for MASS_EDIT_TOO_MANY, `reason`
 * for REQUEST_NOT_VALID, nothing for the rest), as plain literals or names, and the reason is a short upper-case token.
 */
const SRC = join(__dirname, '..');
const SAFE_PARAM_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const REASON_TOKEN = /^[A-Z][A-Z0-9_]{2,39}$/;
const PARAMS_OF: Readonly<Record<string, readonly string[]>> = { MASS_EDIT_TOO_MANY: ['max'], TOO_MANY_REQUESTS: ['seconds'], REQUEST_NOT_VALID: ['reason'] };

const CODES: Record<string, string> = Object.fromEntries(Object.entries(problems) as Array<[string, string]>);

/**
 * How many throws say each code, at the very least (K2 as reviewed). A code that is dropped from a throw leaves the page on the thrower's English, and no other test fails: the web's contract test is
 * satisfied by any mention of the name (ROOM_NOT_FOUND is also a frame reason in class-teacher.types.ts), and the unit specs read `message`. A site added later may raise a number here.
 */
const AT_LEAST: Readonly<Record<string, number>> = {
  ABSENCE_ONLY_REPORTER: 1, ABSENCE_REPORT_NOT_FOUND: 1, ACADEMIC_YEAR_NOT_FOUND: 47, ACCESS_DENIED: 2, ACTION_NOT_FOUND: 1, ACTION_NOT_PERMITTED: 1,
  ACTIVITY_NOT_FOUND: 1, API_KEY_INVALID: 2, API_KEY_LACKS_SCOPE: 1, API_KEY_MISSING: 2, ATTENDANCE_NOT_ON_ROSTER: 1,
  ATTENDANCE_NOT_YOUR_LESSON: 1, AUTH_TOKEN_INVALID: 1, BLOCK_NOT_FOUND: 3, BOOKING_ALREADY_DECIDED: 4, BOOKING_ONLY_BOOKER: 2, CALENDAR_LESSON_COMPLETED: 2,
  CALENDAR_LESSON_NOT_CANCELLED: 1, CALENDAR_LESSON_NOT_SCHEDULED: 1, CANCELLATION_NOT_FOUND: 1, CHANGE_LESSON_CANNOT_MOVE: 1, CHANGE_LESSON_CHANGED: 1,
  CHANGE_LESSON_GONE: 1, CHANGE_TIME_TAKEN: 1, COVERAGE_PLANNED_ADMIN_ONLY: 1, COVER_AVAILABILITY_NOT_FOUND: 1, COVER_POOL_MEMBER_NOT_FOUND: 1,
  COVER_REASON_NOT_FOUND: 1, DATE_RANGE_ORDER: 5, DRAFT_RANGE_OUTSIDE: 1, DUTIES_OWN_ONLY: 1, EMPLOYMENT_NOT_FOUND: 1, EMPLOYMENT_PERIOD_NOT_FOUND: 1,
  EXEMPT_NEEDS_LOCK: 2, EXEMPT_NOT_FOR_PLACED: 1, EXEMPT_NOT_FOR_TRAY: 1, EXTERNAL_BOOKING_ALREADY_CANCELLED: 1, EXTERNAL_BOOKING_DAY_ALREADY_CANCELLED: 1, EXTERNAL_BOOKING_DAY_NOT_FOUND: 1,
  EXTERNAL_BOOKING_NOT_FOUND: 5, FAMILY_NOT_GUARDIAN: 1, FAMILY_ROLE_CANNOT_REPORT: 1, FAMILY_STUDENT_ONLY_SELF: 1, FRAME_TIME_NOT_FOUND: 1, GUARDIAN_LINK_NOT_FOUND: 1,
  INVITATIONS_NOT_CONFIGURED: 2, INVITATION_EMAIL_FAILED: 3, LEAVE_REQUEST_NOT_FOUND: 2, LESSON_NOT_FOUND: 27, LOCAL_TIMPLAN_NOT_FOUND: 3, LUNCH_SERVING_NOT_FOUND: 1,
  LUNCH_SITTING_NOT_FOUND: 2, MASS_EDIT_TOO_MANY: 5, NO_MASTER_TIMETABLE: 1, NO_SCHOOL_ON_ACCOUNT: 1, NO_USER_ON_ACCOUNT: 6, OPTIMIZATION_JOB_NOT_FOUND: 1,
  PUBLIC_LINK_NOT_FOUND: 1, PUBLIC_SCHEDULE_NOT_FOUND: 1, RAST_NOT_FOUND: 1, 
  REQUEST_NOT_VALID: 94, RESOURCE_BOOKING_NOT_FOUND: 4, ROOM_BOOKED_AT_TIME: 1, ROOM_HELD_BY_BOOKING: 1, ROOM_NOT_FOUND: 3, ROOM_RULE_NOT_FOUND: 1,
  ROOM_TAKEN_BY_LESSON: 1, ROOM_USED_BY_LESSON: 1, ROSTERS_STAFF_ONLY: 1, SCHEDULE_VERSION_NOT_FOUND: 5, SCHOOL_CONTEXT_MISSING: 1, SCHOOL_EXPORT_NOT_FOUND: 2,
  STUDENT_GROUP_NOT_FOUND: 9, STUDENT_NOT_FOUND: 3, SUBJECT_ACCESS_PERSON_NOT_FOUND: 1, SUBJECT_EXPORT_TOO_LARGE: 1, SUBJECT_NOT_FOUND: 5,
  SUBSTITUTE_NOT_ACTIVE_TEACHER: 1, SUGGESTION_RUN_NOT_FOUND: 1, TEACHER_ABSENCE_NOT_FOUND: 1, TEACHER_NOT_FOUND: 2, TEACHER_WORK_RULES_OWN_ONLY: 1,
  TEACHING_POST_NOT_FOUND: 5, TIME_ORDER: 5, TOO_MANY_REQUESTS: 5, UNKNOWN_FORMAT: 2, VERSION_NAME_INVALID: 2, VERSION_SNAPSHOT_INVALID: 9,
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
