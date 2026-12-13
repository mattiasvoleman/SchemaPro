import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import * as kept from './kept-sentences';
import { NAMED_CHECKS } from './utils/prisma-errors';

/**
 * The codes of kept-sentences.ts at the places that throw them, read as source.
 *
 * They exist so that a refusal whose Swedish sentence is already right can be held by a name. The web must have NO sentence for them: a code it has a sentence for
 * is said from the catalogue (api-error-text.ts), and a refusal that was kept as the gateway wrote it would then be said in other words. A code that is to be said
 * in two languages goes to problems.ts, which the web's contract test asks a sentence for.
 */
const SRC = join(__dirname, '..');
const CODES: Record<string, string> = Object.fromEntries(Object.entries(kept) as Array<[string, string]>);
const WEB_REGISTRY = readFileSync(join(SRC, '..', 'web', 'lib', 'problem-codes.ts'), 'utf8');

/**
 * How many sites throw each code, as of K2b (granskning av #726): a site that loses its `code` is a refusal the web and a test can no longer hold by its name, and "at least once" does not see it for a code with
 * four sites (TEACHER_TWICE_ON_POST). A site added later may raise a number here.
 */
const AT_LEAST: Readonly<Record<string, number>> = {
  ADMIN_PROFILE_ADMIN_ONLY: 1, BLOCK_HAS_NO_POSTS: 1, BLOCK_NAMES_NOT_TWO: 1, CHANGES_EMPTY: 1, CONSECUTIVE_RULE_HALF: 2, COVERAGE_LAYER_NO_GROUP_VIEW: 1,
  DUTY_SLOTS_OR_BLOCKED_SLOT: 1, EMPLOYMENT_HISTORY_OWN_ONLY: 1, EXTERNAL_BOOKING_CONTACT_MISSING: 2, EXTERNAL_BOOKING_RULE_NO_DAYS: 1, FAMILY_WEEK_INVALID: 1,
  HALF_NAMES_NOT_TWO: 1, HALF_SUBJECTS_COUNT: 1, HALVES_EXISTING_OR_NEW: 1, HR_READ_ADMIN_ROLES: 1, HR_READ_ROLES: 1, IMPORT_ROW_NUMBERS_MISMATCH: 1,
  LOCAL_TIMPLAN_GRADE_SPAN_HALF: 2, LUNCH_RULE_HALF: 1, LUNCH_WINDOW_ORDER: 1, ROOM_GRADES_ORDER: 1, ROOM_PREFERENCE_GRADES_HALF: 1, ROOM_PREFERENCE_GRADES_ORDER: 1,
  ROOM_PREFERENCE_TARGET_AMBIGUOUS: 1, SCOPE_ASSESSMENT_EMPTY: 1, SCOPE_DAY_WITHOUT_INITIATIVE: 1, SCOPE_INITIATIVE_WITHOUT_DAY: 1, SCOPE_NOT_IN_FORCE_YEAR: 1,
  SCOPE_NUMBERING_UNCOVERED: 1, SHARES_LENGTH_INVALID: 1, SHARE_MINUTES_NO_SUCH_SHARE: 1, STAGE_STUDENT_MISSING: 1, STUDENTS_ONLY_IN_GROUPS: 1,
  SUPERVISION_AREA_NAME_MISSING: 1, SUPERVISION_GRADES_HALF: 1, TEACHER_TWICE_ON_POST: 4, TIMPLAN_NO_GRADE_0_IN_TEN_YEAR_YEAR: 1, TIOARIG_YEAR_TOO_EARLY: 2,
  WORK_RULES_TEACHERS_ONLY: 1,
  // The database's checks (NAMED_CHECKS), each thrown from the table's one row.
  LOCAL_TIMPLAN_NAME_INVALID: 1, PLANNING_WEEKS_OUT_OF_RANGE: 1, TIMPLAN_DECISION_NOTE_INVALID: 1, LOCAL_TIMPLAN_GRADE_SPAN_INVALID: 1,
  TIMPLAN_ENTRY_GRADE_OUT_OF_RANGE: 1, TIMPLAN_ENTRY_MINUTES_OUT_OF_RANGE: 1, TIMPLAN_ENTRY_NOTE_TOO_LONG: 1, YEAR_TIMPLAN_GRADE_OUT_OF_RANGE: 1,
  OPEN_AFTER_DAYS_OUT_OF_RANGE: 1, TEACHER_LOAD_PERCENT_OUT_OF_RANGE: 1, CO_TEACHER_LOAD_PERCENT_OUT_OF_RANGE: 1, FIRST_TEACHER_PERCENT_OUT_OF_RANGE: 1,
  LECTURER_PERCENT_OUT_OF_RANGE: 1, CAREER_SHARE_TOTAL: 1, TEACHING_DAYS_OUT_OF_RANGE: 1, CONSECUTIVE_LIMIT_OUT_OF_RANGE: 1, CONSECUTIVE_BREAK_OUT_OF_RANGE: 1,
  PAYROLL_NUMBER_INVALID: 1, DAY_CEILING_OUT_OF_RANGE: 1, FREE_DAY_OUT_OF_RANGE: 1, DUTY_LABEL_INVALID: 1, DUTY_MINUTES_OUT_OF_RANGE: 1, DUTY_NOTE_TOO_LONG: 1,
  CREDIT_MINUTES_OUT_OF_RANGE: 1, CREDIT_GRADE_SPAN_HALF: 1, CREDIT_GRADE_SPAN_INVALID: 1, CREDIT_SCOPE_BOTH: 1, CREDIT_NAME_INVALID: 1, CREDIT_NOTE_INVALID: 1,
  TEACHING_BLOCK_NAME_INVALID: 1, SUPERVISION_AREA_NAME_INVALID: 1, SUPERVISION_GRADE_SPAN_INVALID: 1, SUPERVISION_GUARDS_OUT_OF_RANGE: 1, SUPERVISION_DAY_INVALID: 1,
  SUPERVISION_WINDOW_REVERSED: 1, SUPERVISION_OUT_OF_DAY: 1, SUPERVISION_SHIFT_NOT_WHOLE_MINUTES: 1, SUPERVISION_DATES_REVERSED: 1, SUPERVISION_DATES_OFF_WEEKDAY: 1,
  SUPERVISION_NOTE_TOO_LONG: 1, REPLACES_SUBJECT_NOT_TEACHING_GROUP: 1, LESSON_LENGTHS_NOT_CANONICAL: 1, MAPPING_TEMPLATE_TOO_LARGE: 1, MAPPING_TEMPLATE_NAME_INVALID: 1,
  MAPPING_TEMPLATE_HEADER_ROW_INVALID: 1, MAPPING_TEMPLATE_KIND_UNKNOWN: 1,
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
  message: ts.Expression | undefined;
  hasParams: boolean;
}

const SITES: Site[] = sources(SRC).flatMap((file) => {
  const text = readFileSync(file, 'utf8');
  if (!/from '[^']*kept-sentences';/.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Site[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && /Exception$/.test(node.expression.getText()) && node.arguments?.[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
      const body = node.arguments[0];
      const property = (name: string) => body.properties.find((candidate): candidate is ts.PropertyAssignment => ts.isPropertyAssignment(candidate) && candidate.name.getText() === name);
      const code = property('code');
      if (code && ts.isIdentifier(code.initializer) && code.initializer.text in CODES) {
        found.push({
          file: file.slice(SRC.length + 1),
          line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          code: code.initializer.text,
          message: property('message')?.initializer,
          hasParams: property('params') !== undefined,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
});

/** The database's checks are thrown from a table (prisma-errors.ts NAMED_CHECKS), where each row is a site of the code it names. */
const CHECK_SITES: string[] = Object.values(NAMED_CHECKS)
  .map((check) => check.code)
  .filter((code) => code in CODES);

describe('the kept sentences (src/common/kept-sentences.ts)', () => {
  it('names every code by its own text', () => {
    expect(Object.entries(CODES).filter(([name, value]) => name !== value)).toEqual([]);
    expect(Object.keys(CODES).length).toBeGreaterThanOrEqual(30);
  });

  it('throws every code at least once (a code nothing throws is a name for nothing)', () => {
    const thrown = new Set([...SITES.map((site) => site.code), ...CHECK_SITES]);
    expect(Object.keys(CODES).filter((name) => !thrown.has(name))).toEqual([]);
    expect(SITES.length).toBeGreaterThanOrEqual(31);
  });

  it('keeps every site of every code', () => {
    const counted: Record<string, number> = {};
    for (const code of [...SITES.map((site) => site.code), ...CHECK_SITES]) counted[code] = (counted[code] ?? 0) + 1;
    expect(Object.keys(AT_LEAST).sort()).toEqual(Object.keys(CODES).sort());
    expect(Object.entries(AT_LEAST).filter(([name, least]) => (counted[name] ?? 0) < least)).toEqual([]);
  });

  it('gives the web no sentence for any of them, so that the sentence the gateway wrote is the one shown', () => {
    expect(Object.keys(CODES).filter((name) => new RegExp(String.raw`\b${name}\b`).test(WEB_REGISTRY))).toEqual([]);
  });

  it.each(SITES.map((site) => [`${site.file}:${site.line} ${site.code}`, site] as const))('%s: a sentence of its own, and no params (nothing in it for a catalogue to take)', (_where, site) => {
    expect(site.message).toBeDefined();
    expect(site.hasParams).toBe(false);
  });
});
