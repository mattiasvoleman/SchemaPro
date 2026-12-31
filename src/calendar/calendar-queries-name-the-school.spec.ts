import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';
import { pristine } from '../../test/utils/pristine-source';

/**
 * EVERY QUESTION OF THE CALENDAR THAT FILTERS ON A DAY OR A CLOCK NAMES THE SCHOOL.
 *
 * CalendarLessons has several SELECT policies joined by OR, so the school they all require gives the planner no index. A question without "schoolId" of its own and without another key that stays inside the
 * school can then be planned on (date) or (startsAt), which run over every school's rows: with 750 000 rows in another school a publication timed out at 120 s (the review of #834, 2026-12-29).
 *
 * TWO KEYS ARE AS GOOD AS THE SCHOOL: a filter held to values of the row's id or masterLessonId (CalendarLessons_pkey, _masterLessonId_idx) is a handful of rows of one school however it is planned.
 * roomId, studentGroupId and subjectId are no keys, though each has an index and belongs to one school: asked for forty rooms at once, the planner read the whole table instead (prisma-adapter-probe under
 * auto_explain, 750 000 rows in another school, 2026-12-29). `not`, `notIn` and `null` hold to no key, and every arm of an OR needs one.
 * In SQL a key counts where it is held to values handed in (`${...}`), not where it is joined to another table's column: the planner may then start in the lessons by their day.
 *
 * This reads src/ (not the specs) with TypeScript's parser and fails on
 *
 *  1. a SQL template naming "CalendarLessons" where a row of it is held to a day or a time, and neither to a school ("schoolId" of the same alias) nor to a key. Each FROM, JOIN and UPDATE of an alias
 *     needs its own: a last join by id that sorts by the start otherwise lets the planner walk every school's lessons by their start (the absence board, 2026-12-29);
 *  2. a Prisma `where` on the calendar's lessons, on a call or through a relation, that names date, startsAt or endsAt and neither schoolId nor a key beside them;
 *  3. a `where` this cannot follow (a parameter, a value from elsewhere) and that names neither;
 *
 * unless the place is on EXCEPTIONS with its reason. A place is named by its file and the function it stands in.
 *
 * What it does not see: a nested `select` or `include` of lessons under another row (asked by that row's key), and SQL of the database's own functions.
 */

const ROOT = pristine(join(__dirname, '..', '..'));
const SRC = join(ROOT, 'src');

/**
 * Places that may ask without the school, and why each is right: they start from values handed in, or from the groups of one year, and reach the lessons by one of their keys. A join is no key to this
 * spec, so each is named here rather than let through.
 */
const EXCEPTIONS: Record<string, string> = {
  'src/calendar/schedule-versions.service.ts unlaidOf: SQL c': 'asks, for each lesson named by id, whether it has a row ahead (masterLessonId)',
  'src/calendar/tray-rows.ts endSettledTrayNotes: SQL c': 'asks, for each lesson of the year that carries a tray note, whether a row of it is left (masterLessonId)',
  'src/calendar/tray-rows.ts pendingTrayRows: SQL c': 'the rows of the parked lessons that carry a tray note (masterLessonId)',
  'src/calendar/tray-rows.ts rowsTrayWouldTake: SQL c': 'the rows of the lessons the tray holds (masterLessonId)',
  'src/calendar/tray-rows.ts takeTrayRows: SQL c': 'the rows of the lessons the tray holds (masterLessonId)',
  'src/calendar/tray-rows.ts trayWouldTakeAny: SQL c': 'the rows of the lessons the tray holds (masterLessonId)',
  'src/publication/draft-publish.ts settleTrayNotes: SQL c': 'the rows of the lessons the tray holds (masterLessonId)',
  'src/publication/split-band.ts lessonsWithRowsOutsideTheirWeeks: SQL c': 'the rows of the lessons whose weeks are handed in (masterLessonId)',
  'src/publication/split-band.ts moveRowsByDays: SQL c': 'the rows of the donor lessons handed in (masterLessonId)',
  // The timplan's figures of a year or a period: every group of one year, by each group's index (studentGroupId). A school held to the lesson makes the planner read a second index beside it, which made the
  // horizon of a year of 45 000 rows twice as slow (measured 2026-12-29). The one statement narrowed to days asks by the school (bySchool, pinned in timplan-delivered.sql.spec.ts).
  'src/timplan/timplan-delivered.sql.ts deliveredLessons: SQL cl': 'the lessons of the groups of one year, a year or a period of it (studentGroupId); datesStatement adds the school',
  'src/timplan/timplan-delivered.sql.ts horizonStatement: SQL cl': 'the whole year of the groups of one year (studentGroupId)',
  'src/timplan/timplan-delivered.sql.ts publishedHorizonStatement: SQL cl': 'the whole year of the groups of one year (studentGroupId)',
};

const TIMES = ['date', 'startsAt', 'endsAt'];
const KEYS = ['id', 'masterLessonId'];
const METHODS = ['findMany', 'findFirst', 'findFirstOrThrow', 'count', 'aggregate', 'groupBy', 'updateMany', 'updateManyAndReturn', 'deleteMany'];
/** The names a relation to the lessons goes by (prisma/schema.prisma). */
const RELATIONS = ['calendarLesson', 'calendarLessons', 'fromLesson', 'toLesson'];
/** SQL fragments that hold the lessons' alias `c` to a time, written where the table is not named. */
const TIME_FRAGMENTS = ['reconcilableRowsSql(', 'rewritableRowsSql('];
/** A row's own day, or the day of the part that governs it (moved-from.ts), compared with something: it holds the lessons' alias `c` to a day though no column is named. Selected or grouped by, it holds nothing. */
const OWN_DAY_HELD = /\$\{(?:OWN|PART)_DAY\}\s*(?:=|<|>|BETWEEN\b)|(?:=|<|>)\s*\$\{(?:OWN|PART)_DAY\}/;
const NOT_ALIASES = ['WHERE', 'SET', 'JOIN', 'LEFT', 'INNER', 'ON', 'ORDER', 'FOR', 'USING', 'GROUP', 'LIMIT', 'UNION', 'RETURNING', 'AND'];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__fixtures__' ? [] : sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}

const parse = (name: string, text: string): ts.SourceFile => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);

/** What a filter says of the lessons' own columns. */
interface Says {
  time: boolean;
  school: boolean;
  keyed: boolean;
  /** Set where some part of it could not be followed. */
  unknown: boolean;
}
const NOTHING: Says = { time: false, school: false, keyed: false, unknown: false };
const UNKNOWN: Says = { ...NOTHING, unknown: true };
/** Both hold: a time, a school or a key of either holds. */
const both = (a: Says, b: Says): Says => ({ time: a.time || b.time, school: a.school || b.school, keyed: a.keyed || b.keyed, unknown: a.unknown || b.unknown });
/** One of them holds: a time of either may, a school or a key only where each arm has one of the two. */
const either = (a: Says, b: Says): Says => {
  const held = (of: Says) => of.school || of.keyed;
  const school = a.school && b.school;
  return { time: a.time || b.time, school, keyed: !school && held(a) && held(b), unknown: a.unknown || b.unknown };
};
/** `{ not: ... }`, `{ notIn: ... }` and `null` hold a column to no key. */
const holds = (value: ts.Expression): boolean =>
  value.kind !== ts.SyntaxKind.NullKeyword &&
  !(ts.isObjectLiteralExpression(value) && value.properties.every((member) => ts.isPropertyAssignment(member) && !['in', 'equals'].includes(nameOf(member.name))));

const nameOf = (node: ts.PropertyName | ts.BindingName | undefined): string => (node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : '');

/** The function a node stands in, for naming the place: the nearest one with a name. */
function placeOf(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name) return nameOf(at.name);
    if (ts.isVariableDeclaration(at) && at.initializer && (ts.isArrowFunction(at.initializer) || ts.isFunctionExpression(at.initializer))) return nameOf(at.name);
  }
  return '(module)';
}

class Reader {
  /** Every function of the sources by its name, for the helpers a `where` is made by. */
  private readonly functions = new Map<string, ts.FunctionLikeDeclaration[]>();

  constructor(private readonly files: ts.SourceFile[]) {
    for (const file of files) {
      const visit = (node: ts.Node): void => {
        if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) this.add(nameOf(node.name), node);
        if (ts.isVariableDeclaration(node) && node.initializer && ts.isArrowFunction(node.initializer)) this.add(nameOf(node.name), node.initializer);
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
  }

  private add(name: string, declaration: ts.FunctionLikeDeclaration): void {
    this.functions.set(name, [...(this.functions.get(name) ?? []), declaration]);
  }

  /** The places of one file that ask without the school. */
  violations(file: ts.SourceFile): string[] {
    const found: string[] = [];
    const where = (node: ts.Node) => `${relative(ROOT, file.fileName)} ${placeOf(node)}`;
    const judge = (node: ts.Node, says: Says) => {
      if (says.school || says.keyed) return;
      if (says.unknown) found.push(`${where(node)}: a where that cannot be followed`);
      else if (says.time) found.push(`${where(node)}: Prisma`);
    };
    const visit = (node: ts.Node, insideSql: boolean): void => {
      const template = ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node);
      let sql = insideSql;
      if (template && !insideSql) {
        const text = node.getText(file);
        if (/"CalendarLessons"/.test(text)) {
          sql = true;
          for (const alias of sqlWithoutSchool(text)) found.push(`${where(node)}: SQL ${alias}`);
        }
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && METHODS.includes(node.expression.name.text)) {
        const model = node.expression.expression;
        if (ts.isPropertyAccessExpression(model) && model.name.text === 'calendarLesson') {
          const argument = node.arguments[0];
          const filter = argument && ts.isObjectLiteralExpression(argument) ? this.property(argument, 'where') : argument;
          if (filter) judge(node, this.says(filter, new Set()));
        }
      }
      // The lessons reached through a relation of another table's where.
      if (ts.isPropertyAssignment(node) && RELATIONS.includes(nameOf(node.name)) && insideWhere(node)) {
        judge(node, this.says(relationFilter(node.initializer), new Set()));
      }
      ts.forEachChild(node, (child) => visit(child, sql));
    };
    visit(file, false);
    return found;
  }

  private property(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
    for (const member of object.properties) {
      if (ts.isPropertyAssignment(member) && nameOf(member.name) === name) return member.initializer;
      if (ts.isShorthandPropertyAssignment(member) && member.name.text === name) return member.name;
    }
    return undefined;
  }

  private says(node: ts.Expression, seen: Set<ts.Node>): Says {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) return this.says(node.expression, seen);
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.reduce<Says>((all, member) => {
        if (ts.isSpreadAssignment(member)) return both(all, this.says(member.expression, seen));
        const name = nameOf(member.name);
        if (TIMES.includes(name)) return both(all, { ...NOTHING, time: true });
        if (name === 'schoolId') return both(all, { ...NOTHING, school: true });
        if (KEYS.includes(name)) return both(all, { ...NOTHING, keyed: ts.isShorthandPropertyAssignment(member) || (ts.isPropertyAssignment(member) && holds(member.initializer)) });
        if (!ts.isPropertyAssignment(member) || !['AND', 'OR', 'NOT'].includes(name)) return all;
        const parts = ts.isArrayLiteralExpression(member.initializer) ? [...member.initializer.elements] : [member.initializer];
        const each = parts.map((part) => this.says(ts.isSpreadElement(part) ? part.expression : part, seen));
        if (name === 'OR') return both(all, each.length > 0 ? each.reduce(either) : NOTHING);
        const joined = each.reduce(both, NOTHING);
        return both(all, name === 'NOT' ? { ...joined, school: false, keyed: false } : joined);
      }, NOTHING);
    }
    if (ts.isArrayLiteralExpression(node)) return node.elements.reduce<Says>((all, element) => both(all, this.says(ts.isSpreadElement(element) ? element.expression : element, seen)), NOTHING);
    if (ts.isConditionalExpression(node)) return either(this.says(node.whenTrue, seen), this.says(node.whenFalse, seen));
    if (ts.isIdentifier(node)) {
      if (node.text === 'undefined') return NOTHING;
      const declared = declarationOf(node);
      if (!declared?.initializer) return UNKNOWN;
      if (seen.has(declared)) return NOTHING;
      return this.says(declared.initializer, new Set([...seen, declared]));
    }
    if (ts.isCallExpression(node)) {
      const callee = ts.isIdentifier(node.expression) ? node.expression.text : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : '';
      // A list built from a list: what each element says.
      if (['map', 'flatMap'].includes(callee) && node.arguments[0] && ts.isArrowFunction(node.arguments[0])) return this.returned(node.arguments[0], seen);
      const made = this.functions.get(callee);
      if (!made) return UNKNOWN;
      return made.map((declaration) => this.returned(declaration, seen)).reduce(either);
    }
    return UNKNOWN;
  }

  private returned(declaration: ts.FunctionLikeDeclaration, seen: Set<ts.Node>): Says {
    if (!declaration.body) return UNKNOWN;
    if (seen.has(declaration)) return NOTHING;
    const inside = new Set([...seen, declaration]);
    if (!ts.isBlock(declaration.body)) return this.says(declaration.body, inside);
    const returns: Says[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isReturnStatement(node) && node.expression) returns.push(this.says(node.expression, inside));
      if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
    };
    ts.forEachChild(declaration.body, visit);
    return returns.length > 0 ? returns.reduce(either) : UNKNOWN;
  }
}

/** The declaration of a name, looked for in the blocks around the place it is used in. */
function declarationOf(use: ts.Identifier): ts.VariableDeclaration | undefined {
  for (let at: ts.Node | undefined = use.parent; at; at = at.parent) {
    if (!ts.isBlock(at) && !ts.isSourceFile(at)) continue;
    for (const statement of at.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      const found = statement.declarationList.declarations.find((declaration) => nameOf(declaration.name) === use.text);
      if (found) return found;
    }
  }
  return undefined;
}

const insideWhere = (node: ts.Node): boolean => {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isPropertyAssignment(at) && ['select', 'include', 'data'].includes(nameOf(at.name))) return false;
    if (ts.isPropertyAssignment(at) && nameOf(at.name) === 'where') return true;
  }
  return false;
};

/** `{ is: X }`, `{ some: X }` and the like are X; a relation filter otherwise is itself. */
function relationFilter(node: ts.Expression): ts.Expression {
  if (!ts.isObjectLiteralExpression(node)) return node;
  for (const member of node.properties) {
    if (ts.isPropertyAssignment(member) && ['is', 'some', 'none', 'every'].includes(nameOf(member.name))) return member.initializer;
  }
  return node;
}

/** The aliases of "CalendarLessons" in a statement that are held to a day or a time and neither to a school nor to a key. */
export function sqlWithoutSchool(sql: string): string[] {
  // An UPDATE's assignments are no conditions.
  const conditions = sql.replace(/\bSET\b[\s\S]*?(?=\bFROM\b|\bWHERE\b)/g, ' ');
  const aliases = new Set(
    [...conditions.matchAll(/"CalendarLessons"(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/g)].map((match) => (match[1] && !NOT_ALIASES.includes(match[1].toUpperCase()) ? match[1] : '')),
  );
  /** How many times a statement takes rows of the table under an alias. */
  const uses = (alias: string) => [...conditions.matchAll(/(?:FROM|JOIN|UPDATE)\s+"CalendarLessons"(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/g)].filter((match) => (match[1] && !NOT_ALIASES.includes(match[1].toUpperCase()) ? match[1] : '') === alias).length;
  return [...aliases].filter((alias) => {
    const column = (name: string) => (alias ? `\\b${alias}\\."${name}"` : `(?<![.\\w])"${name}"`);
    const key = `(?:${KEYS.map(column).join('|')}|${alias ? `\\b${alias}\\.id\\b` : '(?<![.\\w"])id\\b'})`;
    const keys = conditions.match(new RegExp(`${key}\\s*(?:=\\s*(?:ANY\\s*\\(\\s*)?|IN\\s*\\(\\s*)\\$\\{`, 'g'))?.length ?? 0;
    const time = `(?:${TIMES.map(column).join('|')})`;
    const held = new RegExp(`${time}\\s*(?:=|<|>|!=|BETWEEN\\b|IN\\b|IS\\s+DISTINCT)|(?:=|<|>)\\s*${time}`).test(conditions) || (alias === 'c' && (TIME_FRAGMENTS.some((call) => sql.includes(call)) || OWN_DAY_HELD.test(conditions)));
    const schools = conditions.match(new RegExp(`${column('schoolId')}\\s*=|=\\s*${column('schoolId')}`, 'g'))?.length ?? 0;
    return held && schools + keys < Math.max(1, uses(alias));
  }).map((alias) => alias || '(no alias)');
}

describe('every question of the calendar that filters on a day or a clock names the school', () => {
  const files = sources(SRC).map((path) => parse(path, readFileSync(path, 'utf8')));
  const reader = new Reader(files);
  const found = files.flatMap((file) => reader.violations(file));

  it('has no such question outside the exceptions', () => {
    expect([...new Set(found)].filter((place) => !(place in EXCEPTIONS)).sort()).toEqual([]);
  });

  it('keeps no exception for a place that no longer asks', () => {
    expect(Object.keys(EXCEPTIONS).filter((place) => !found.includes(place))).toEqual([]);
  });

  describe('reads what it is given', () => {
    const of = (text: string) => {
      const file = parse(join(SRC, 'x.ts'), text);
      return new Reader([file]).violations(file).map((line) => line.replace('src/x.ts ', ''));
    };

    it.each([
      ['a day without the school', 'const f = (tx) => tx.calendarLesson.findMany({ where: { date: day } });', ['f: Prisma']],
      ['the school beside the day', 'const f = (tx) => tx.calendarLesson.findMany({ where: { schoolId, date: day } });', []],
      ['a key beside the day', 'const f = (tx) => tx.calendarLesson.findMany({ where: { masterLessonId: { in: ids }, date: day } });', []],
      ['a key refused is no key', 'const f = (tx) => tx.calendarLesson.findMany({ where: { id: { notIn: ids }, masterLessonId: null, roomId: { not: room }, date: day } });', ['f: Prisma']],
      ['each arm of an OR held, by the school or by a key', 'const f = (tx) => tx.calendarLesson.findMany({ where: { date, OR: [{ masterLessonId: lesson }, { schoolId }] } });', []],
      ['one arm of an OR held to nothing', 'const f = (tx) => tx.calendarLesson.findMany({ where: { date, OR: [{ masterLessonId: lesson }, { status }] } });', ['f: Prisma']],
      ['a room, a class or a subject is no key', 'const f = (tx) => tx.calendarLesson.findMany({ where: { roomId: room, studentGroupId: group, subjectId: subject, date: day } });', ['f: Prisma']],
      ['nor in SQL', 'const f = () => sql`SELECT 1 FROM "CalendarLessons" c WHERE c."roomId" = ANY(${rooms}::uuid[]) AND c."studentGroupId" = ${group} AND c."startsAt" > n`;', ['f: SQL c']],
      ['a day asked as the row\'s own day', 'const f = () => sql`SELECT 1 FROM "CalendarLessons" c WHERE ${OWN_DAY} >= ${from}::date`;', ['f: SQL c']],
      ['the own day selected, not asked', 'const f = () => sql`SELECT ${OWN_DAY}::text FROM "CalendarLessons" c WHERE c."status" = ${status}`;', []],
      ['SQL with a key', 'const f = () => sql`SELECT 1 FROM "CalendarLessons" c WHERE c."masterLessonId" = ANY(${ids}::uuid[]) AND c."startsAt" > n`;', []],
      ['SQL by id', 'const f = () => sql`SELECT 1 FROM "CalendarLessons" c WHERE c.id IN (${ids}) AND c."startsAt" > n`;', []],
      ['a key joined to another table is no key', 'const f = () => sql`SELECT 1 FROM "CalendarLessons" c JOIN "MasterLessons" m ON m.id = c."masterLessonId" WHERE c."date" = d`;', ['f: SQL c']],
      ['a where held in a name, with a spread', 'function f(tx) { const where = { ...(x ? { date: day } : {}) }; return tx.calendarLesson.count({ where }); }', ['f: Prisma']],
      ['a where made by a helper', 'const by = (status) => ({ status, startsAt: { gt: now } }); const f = (tx) => tx.calendarLesson.findMany({ where: by(1) });', ['f: Prisma']],
      ['the school in one branch of an OR only', 'const f = (tx) => tx.calendarLesson.findMany({ where: { OR: [{ schoolId, date }, { startsAt }] } });', ['f: Prisma']],
      ['the day through a relation', 'const f = (tx) => tx.attendanceRecord.findMany({ where: { calendarLesson: { date: day } } });', ['f: Prisma']],
      ['the day through a move', 'const f = (tx) => tx.lessonPupilMove.findMany({ where: { fromLesson: { date: day } } });', ['f: Prisma']],
      ['the day in a write that answers its rows', 'const f = (tx) => tx.calendarLesson.updateManyAndReturn({ where: { date: day }, data });', ['f: Prisma']],
      ['the school through the relation', 'const f = (tx) => tx.attendanceRecord.findMany({ where: { calendarLesson: { is: { schoolId, date: day } } } });', []],
      ['a select of the day is no filter', 'const f = (tx) => tx.attendanceRecord.findMany({ where: { id }, select: { calendarLesson: { select: { date: true } } } });', []],
      ['a where from outside', 'const f = (tx, where) => tx.calendarLesson.findMany({ where });', ['f: a where that cannot be followed']],
      ['SQL with a day and no school', 'const f = () => sql`SELECT 1 FROM "CalendarLessons" c WHERE c."date" BETWEEN a AND b`;', ['f: SQL c']],
      ['SQL with the school', 'const f = () => sql`SELECT 1 FROM "CalendarLessons" c WHERE c."schoolId" = s AND c."date" = d`;', []],
      ['a join on the day, the school on the other alias only', 'const f = () => sql`SELECT 1 FROM "CalendarLessons" p JOIN "CalendarLessons" o ON o."date" = p."date" WHERE p."schoolId" = s`;', ['f: SQL o']],
      ['each use of an alias names the school for itself', 'const f = () => sql`WITH k AS (SELECT c.id FROM "CalendarLessons" c WHERE c."schoolId" = s AND c."date" = d) SELECT 1 FROM k JOIN "CalendarLessons" c ON c.id = k.id ORDER BY c."startsAt"`;', ['f: SQL c']],
      ['the school at each use', 'const f = () => sql`WITH k AS (SELECT c.id FROM "CalendarLessons" c WHERE c."schoolId" = s AND c."date" = d) SELECT 1 FROM k JOIN "CalendarLessons" c ON c."schoolId" = s AND c.id = k.id ORDER BY c."startsAt"`;', []],
      ['a fragment that holds the time', 'const f = () => sql`SELECT 1 FROM "CalendarLessons" c WHERE ${reconcilableRowsSql(now)}`;', ['f: SQL c']],
      ['an assignment is no condition', 'const f = () => sql`UPDATE "CalendarLessons" c SET "startsAt" = v.s FROM v WHERE c.id = v.id`;', []],
      ['a day read is no condition', 'const f = () => sql`SELECT c."date"::text FROM "CalendarLessons" c WHERE c.status = x`;', []],
    ])('%s', (_, text, expected) => {
      expect(of(text)).toEqual(expected);
    });
  });
});
