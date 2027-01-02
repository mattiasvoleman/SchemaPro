import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';
import { pristine } from '../../test/utils/pristine-source';

/**
 * WHO READS A ROSTER, AND ON WHICH BASIS.
 *
 * Förberäknade klasslistor hold only while every roster read of a läsår goes
 * through its basis (projected-rosters.ts) — or is CURRENT on purpose. This
 * spec reads src/ (not the specs) and fails on:
 *
 *  1. a roster query in a file nobody has classified: a Users read or count
 *     whose arguments mention the home class, any StudentGroupMembers read,
 *     a read of any model that selects or filters through a group's members
 *     (`members`, `teachingMembers`) or a pupil's (`groupMemberships`), or
 *     raw SQL over either;
 *  2. a Users roster query, or a members relation read, outside
 *     projected-rosters.ts in a file classified PROJECTED — its home side must
 *     go through the helpers, so CURRENT runs the reader's own query and
 *     PROJECTED lays the overlay over it;
 *  3. a literal `kind: 'CURRENT'` basis outside projected-rosters.ts — a
 *     reader that builds its own CURRENT reads empty classes for a rolled
 *     year without anybody deciding so;
 *  4. a controller route that reaches rostersOfYear whose roles are not
 *     within SCHOOL_ADMIN and TEACHER: under a pupil's or a guardian's RLS
 *     the projection's school-wide reads degenerate to the caller's own row;
 *  5. a change in the set of routes that reach rostersOfYear. Each of them
 *     answers R6's 409 ROLLOVER_NOT_ACTIVATED for a year two steps ahead, or
 *     for a rolled year in a school with no active year — reports and the
 *     staffing checks too, not only the six sites that refused before the
 *     projection. A route that joins the list starts refusing, and one that
 *     leaves it stops; either is a decision, so the list is written out.
 */

const ROOT = pristine(join(__dirname, '..', '..'));
const SRC = join(ROOT, 'src');

type Basis = 'PROJECTED' | 'CURRENT' | 'SOURCE';

/** Every file of src/ that reads a roster, and why on that basis. */
const CLASSIFIED: Record<string, { basis: Basis; why: string }> = {
  'src/year-rollover/projected-rosters.ts': { basis: 'PROJECTED', why: 'the read helpers themselves' },
  'src/attendance/attendance.service.ts': {
    basis: 'CURRENT',
    why: 'Elevens dag: one pupil’s own row as it is, asked onwards through childFacts and childLessonsAmong (family-schedule.service.ts) for the lessons of one day',
  },
  'src/call-home/call-home.service.ts': {
    basis: 'CURRENT',
    why: 'Ring hem: the names and class of the caller’s mentees today; a lesson’s pupils are asked through calendar/lesson-roster.ts',
  },
  'src/optimization/room-eligibility.ts': {
    basis: 'PROJECTED',
    why: 'loadRosters: generation, room proposals, the load report and attendanceSpan; memberships are read as they are, the activation does not touch them',
  },
  'src/calendar/master-lessons.service.ts': {
    basis: 'PROJECTED',
    why: 'pupil clashes of a lesson placed by hand; rosterOf reads memberships as they are',
  },
  'src/timplan/timplan-coverage.service.ts': { basis: 'PROJECTED', why: 'planned coverage; memberships as they are' },
  'src/publication/publication-gates.reader.ts': {
    basis: 'PROJECTED',
    why: 'PUB_CLASHES: pupils shared between groups, the board’s question asked of the whole year; memberships as they are',
  },
  'src/publication/direct-reach.service.ts': {
    basis: 'CURRENT',
    why: 'who a change in Direkt can reach at most, as pupils are now: a count of guardians that leaves out those whose child is only placed in a later year’s class and has not started',
  },
  'src/publication/public-links.service.ts': {
    basis: 'CURRENT',
    why: 'whether a share link answers: app.public_timetable counts a teaching group’s active members as they are, so the list asks the same',
  },
  'src/publication/activity-replacements.ts': {
    basis: 'CURRENT',
    why: 'which teaching groups lie wholly inside the classes an activity names (their pupils are away with the class); the lessons it cancels are this term’s, and the rosters it plans by come from lesson-roster.ts',
  },
  'src/notifications/notifications.service.ts': {
    basis: 'CURRENT',
    why: 'childrenToName: a guardian’s children as they are now, with the home class’s name to tell two of one name apart in a notice; not a roster, and who is told is lesson-roster.ts’s',
  },
  'src/school-export/lists.ts': {
    basis: 'CURRENT',
    why: 'hela skolans data: the lists the pages export (the active year’s classes, a pupil’s home class and the teaching-group memberships as they are) in the file the pages’ own export writes; a copy of the school as it stands, never a projection',
  },
  'src/search/search.service.ts': {
    basis: 'CURRENT',
    why: 'Sök: a person’s home class as it is, shown beside the name and matched by the word typed; the search is of the school as it stands, as the people page’s own search box is, never of a coming year',
  },
  'src/year-rollover/activation-plan.ts': { basis: 'SOURCE', why: 'what the projection and the activation are computed from' },
  'src/year-rollover/rollover-source.ts': {
    basis: 'SOURCE',
    why: 'the rollover reads its own source year; ROLLOVER_SOURCE_NOT_ACTIVATED refuses a source whose pupils have not moved in',
  },
  'src/calendar/conflict-reads.ts': {
    basis: 'PROJECTED',
    why: 'an import’s clash scan reads the roster of a group once for the file instead of once per row; the home side through readHomePupils and the basis, memberships as they are',
  },
  'src/calendar/lesson-roster.ts': {
    basis: 'CURRENT',
    why: 'who attends a lesson, for every caller: the attendance check and the register’s list (real people at dated lessons, it writes rows), every lesson notice and avbokning digest, and the teacher app’s broadcast (nobody is told about next year’s class before the activation)',
  },
  'src/integration/ss12000.service.ts': { basis: 'CURRENT', why: 'an external export, of the active year by design' },
  'src/checklists/consent.service.ts': {
    basis: 'CURRENT',
    why: 'Checklistor: a consent list is about its class as the class is placed now (the pupils of the home class today, and the pupils who have an answer on the list, who keep it when they move); no lesson’s roster and no history of the class',
  },
  'src/checklists/instruction.service.ts': {
    basis: 'CURRENT',
    why: 'Checklistor: a group’s pupils to tick an instruction for, as they are placed now; the proof itself belongs to the pupil and follows them through every change of class and every rollover, so it reads no class history',
  },
  'src/ack/ack.service.ts': {
    basis: 'CURRENT',
    why: 'Kvittens: the pupils a request can be about, every active pupil of the school or a mentor’s mentees today, with their home class as it is; no lesson’s roster',
  },
  'src/family/family-reads.service.ts': {
    basis: 'CURRENT',
    why: 'the school’s list of a day’s absence reports: the home class shown beside each pupil it is about, as the pupil is placed now; nobody is left out or counted by it',
  },
  'src/family/leave.service.ts': {
    basis: 'CURRENT',
    why: 'the class name shown beside a pupil in the leave inboxes, as the pupil is placed now; who decides is the class history’s (app.leave_mentors), not this',
  },
  'src/integration/ss12000-sync/local-slice.ts': {
    basis: 'CURRENT',
    why: 'the SS12000 sync compares the source with the rows as they are and writes against them; nothing is written into a year that is not active',
  },
  'src/integration/ss12000-sync/ss12000-sync.service.ts': {
    basis: 'CURRENT',
    why: 'the provisioning list: linked people as they are now, with their current class',
  },
  'src/integration/ss12000-sync/apply.ts': {
    basis: 'CURRENT',
    why: 'a sync apply placing pupils in a half (Halvklasser): each pupil’s class and placement as the apply leaves them, the facts the half trigger holds them to',
  },
  'src/integration/ss12000-v2/slice.ts': {
    basis: 'CURRENT',
    why: 'the SS12000 v2.0 provider: an external export of the active and past years as they are (a future year never leaves); class memberships from the history (ENROLLED, below), teaching groups as they are — they carry no dates',
  },
  'src/resources/academic-years.service.ts': { basis: 'CURRENT', why: 'YEAR_HAS_HOME_PUPILS guards real rows' },
  'src/resources/student-groups.service.ts': { basis: 'CURRENT', why: 'shows and writes a group’s members as facts' },
  'src/import/import.service.ts': {
    basis: 'CURRENT',
    why: 'a membership file’s rows placing pupils in a half (Halvklasser): each pupil’s class and placement as written, the facts the half trigger holds them to',
  },
  'src/users/users.service.ts': { basis: 'CURRENT', why: 'a user’s own class, read before it is written' },
  'src/users/left-school.ts': {
    basis: 'CURRENT',
    why: 'who left school and is still active: pupils in no class now, judged by their class history; the home class is what the activation has already moved, never a projection',
  },
  'src/pupil-changes/pupil-changes.service.ts': { basis: 'CURRENT', why: 'one pupil’s own class, locked before a change of it is planned or made' },
  'src/pupil-changes/pupil-changes.job.ts': { basis: 'CURRENT', why: 'one pupil’s own class, locked on the day a planned change is made' },
  'src/intake/prepared-year.ts': {
    basis: 'PROJECTED',
    why: 'Vad kom in for the following year: its classes and pupils as the activation would leave them; memberships as they are',
  },
  'src/intake/intake.service.ts': {
    basis: 'CURRENT',
    why: 'Vad kom in: what the school holds now, of the ACTIVE year (the following year’s pupils are prepared-year.ts’s, since a rolled year’s classes have no pupils in them until the activation): the classes a post reaches through a pupil’s teaching group, the groups with no members, the pupils with no class; the pupils in no half or parallel group are pupil-gaps.read.ts’s, and here only their names are read, by id, when they are asked for',
  },
  'src/users/pupil-gaps.read.ts': {
    basis: 'PROJECTED',
    why: 'Ny elev and Vad kom in: the pupils of each class, and one pupil’s class, as the year’s activation would leave them, against its halves and parallel groups; memberships as they are',
  },
  'src/users/pupil-onboarding.service.ts': { basis: 'CURRENT', why: 'one pupil’s own row and own memberships, as they are; the class of the läsår shown and its pupils are pupil-gaps.read.ts’s' },
  'src/timplan/timplan-stage.service.ts': {
    basis: 'CURRENT',
    why: 'stage totals: home classes from the class history (ENROLLED, below); teaching-group memberships as they are — they carry no dates — for the pupils the history names',
  },
  'src/family/family-coming.service.ts': {
    basis: 'CURRENT',
    why: 'one child’s tests and homework from today on: the child’s own row as it is, asked onwards through childFacts and childLessonsAmong (family-schedule.service.ts)',
  },
  'src/family/family-schedule.service.ts': {
    basis: 'CURRENT',
    why: 'one child’s published week for the family, and whose lesson a homework of Kommande is (family-coming.service.ts asks here): the child’s own row and teaching groups as they are; the home class only on dates its class history (ENROLLED) names',
  },
  'src/crisis/crisis.service.ts': {
    basis: 'CURRENT',
    why: 'Krisläge: the picker of a teacher who finds a pupil who is on none of her lists names every active pupil of the school with the class they are in now (an alarm is the moment, not a year); who stands before which group comes from lesson-roster.ts',
  },
  'src/lesson-log/class-book.service.ts': {
    basis: 'CURRENT',
    why: 'the klassbok (Lektionslogg): the class’s active pupils as it stands today and their teaching groups, to find the other groups’ lessons the roster reader puts them on; a count, written nowhere',
  },
};

/**
 * Every file of src/ that reads the class history (StudentEnrollments, timplan
 * P4), and why. Its own basis, ENROLLED — who sat where, as recorded — beside
 * the three above: a past year's rosters read from the history are neither the
 * rows as they are now (CURRENT) nor the activation's projection (PROJECTED),
 * and a reader that started reading it without anybody deciding so would mix
 * a recorded year with a present one.
 */
// Not listed, since it names the table only as a constant: a bulk delete's
// dry run counts the segments that go with its groups or pupils by key
// (src/common/removal-inventory.ts, StudentEnrollments), a figure with no
// roster and no basis.
const ENROLLED: Record<string, string> = {
  'src/resources/student-groups.service.ts': 'a class with history keeps its läsår: counted before a year change (409 STUDENT_GROUP_HAS_ENROLMENT_HISTORY)',
  'src/timplan/timplan-coverage.service.ts':
    'a past year’s rosters for planned and delivered coverage, when the history has rows for it (enrolmentBasisOf); rostersOfYear otherwise',
  'src/timplan/timplan-stage.service.ts':
    'stage totals: the active year’s pupils (their open segments) and every year they sat in, window by window; no roster basis is asked',
  'src/family/family-schedule.service.ts':
    'one child’s segments over one week, and over the lessons behind the homework of Kommande: a lesson matched only through the home class is theirs on the days the history names that class',
  'src/attendance/attendance.service.ts':
    'Elevens dag: one pupil’s segments in the class they have now, to say the day that class began where the day asked about lies before it; no roster is read from them',
  'src/family/school-days.ts':
    'one pupil’s segments over one leave request: the årskurs of each day, so a lov or studiedag for that årskurs gets no absence (app.leave_school_days, its SQL twin, reads the same)',
  'src/integration/ss12000-v2/slice.ts':
    'SS12000 Group.groupMemberships (a class’s segments, S1’s inclusive endDate) and Person.enrolments (the unbroken chain’s start): who sat where, as recorded, for the active and past years',
};

const STAFF = new Set(['SCHOOL_ADMIN', 'TEACHER']);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, out);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) out.push(path);
  }
  return out;
}

const files = sourceFiles(SRC).map((path) => ({
  path: relative(ROOT, path),
  text: readFileSync(path, 'utf8'),
}));

/** The text of a call from `start` (its callee) to its balanced closing parenthesis. */
function callAt(text: string, start: number, open: number): string {
  let depth = 1;
  let at = open + 1;
  while (depth > 0 && at < text.length) {
    if (text[at] === '(') depth++;
    else if (text[at] === ')') depth--;
    at++;
  }
  return text.slice(start, at);
}

interface RosterQuery {
  path: string;
  line: number;
  model: 'user' | 'studentGroupMember' | 'relation' | 'raw';
  call: string;
}

/** A group's members or a pupil's memberships, selected, included or filtered through. */
const MEMBERS_RELATION = /\b(members|teachingMembers|groupMemberships)\s*:/;

function rosterQueries(): RosterQuery[] {
  const found: RosterQuery[] = [];
  for (const { path, text } of files) {
    const prisma = /\b(\w+)\.(findMany|findFirst|findUnique|findUniqueOrThrow|findFirstOrThrow|count|groupBy|aggregate)\(/g;
    for (let match = prisma.exec(text); match; match = prisma.exec(text)) {
      const call = callAt(text, match.index, match.index + match[0].length - 1);
      const line = text.slice(0, match.index).split('\n').length;
      if (match[1] === 'studentGroupMember' || (match[1] === 'user' && /studentGroup/.test(call))) {
        found.push({ path, line, model: match[1] as RosterQuery['model'], call });
      } else if (MEMBERS_RELATION.test(call)) {
        // A roster read through a relation: the home class's members, a
        // teaching group's, or a pupil's memberships, from any model.
        found.push({ path, line, model: 'relation', call });
      }
    }
    const raw = /\$queryRaw[^`]*`([^`]*)`/g;
    for (let match = raw.exec(text); match; match = raw.exec(text)) {
      if (/"Users"[\s\S]*"studentGroupId"|"studentGroupId"[\s\S]*"Users"|"StudentGroupMembers"/.test(match[1]!)) {
        found.push({ path, line: text.slice(0, match.index).split('\n').length, model: 'raw', call: match[0] });
      }
    }
  }
  return found;
}

describe('the roster-reader inventory', () => {
  const queries = rosterQueries();

  it('finds the roster queries it is meant to (the scan itself works)', () => {
    const where = new Set(queries.map((query) => query.path));
    for (const path of ['src/year-rollover/projected-rosters.ts', 'src/year-rollover/activation-plan.ts', 'src/calendar/lesson-roster.ts']) {
      expect(where).toContain(path);
    }
    // The relation reads too: SS12000's members selects and the share-link
    // list's count of a teaching group's members. Realtime's broadcast had
    // its own until it asked lesson-roster.ts.
    const relations = new Set(queries.filter((query) => query.model === 'relation').map((query) => query.path));
    expect(relations).toEqual(new Set(['src/intake/intake.service.ts', 'src/integration/ss12000.service.ts', 'src/publication/public-links.service.ts']));
  });

  it('classifies no file that reads no roster', () => {
    // A reader that moves onto another file's helpers (realtime onto
    // lesson-roster.ts) leaves the list, or the list names a basis nobody
    // reads on.
    const where = new Set(queries.map((query) => query.path));
    expect(Object.keys(CLASSIFIED).filter((path) => !where.has(path))).toEqual([]);
  });

  it('has every roster query in a classified file', () => {
    const unclassified = queries
      .filter((query) => !(query.path in CLASSIFIED))
      .map((query) => `${query.path}:${query.line} ${query.call.replace(/\s+/g, ' ').slice(0, 120)}`);
    expect(unclassified).toEqual([]);
  });

  it('reads the home class only through the helpers in a PROJECTED file', () => {
    const direct = queries
      .filter(
        (query) =>
          CLASSIFIED[query.path]?.basis === 'PROJECTED' &&
          query.path !== 'src/year-rollover/projected-rosters.ts' &&
          query.model !== 'studentGroupMember',
      )
      .map((query) => `${query.path}:${query.line}`);
    expect(direct).toEqual([]);
    for (const [path, entry] of Object.entries(CLASSIFIED)) {
      if (entry.basis !== 'PROJECTED' || path === 'src/year-rollover/projected-rosters.ts') continue;
      expect([path, files.find((file) => file.path === path)!.text.includes('year-rollover/projected-rosters')]).toEqual([path, true]);
    }
  });

  it('has every read of the class history in a file classified ENROLLED', () => {
    const readers = new Set<string>();
    for (const { path, text } of files) {
      if (/\bstudentEnrollment\.(findMany|findFirst|findUnique|findUniqueOrThrow|findFirstOrThrow|count|groupBy|aggregate)\(/.test(text)) {
        readers.add(path);
      }
      // Raw SQL over the table: a $queryRaw or a Prisma.sql template naming it.
      if (/(?:\$queryRaw|Prisma\.sql)[^`]*`[^`]*"StudentEnrollments"/.test(text)) readers.add(path);
    }
    expect([...readers].sort()).toEqual(Object.keys(ENROLLED).sort());
  });

  it('builds a CURRENT basis nowhere but in projected-rosters.ts', () => {
    const literal = /kind\s*:\s*['"]CURRENT['"]/;
    const builders = files
      .filter((file) => file.path !== 'src/year-rollover/projected-rosters.ts' && literal.test(file.text))
      .map((file) => file.path);
    expect(builders).toEqual([]);
  });

  describe('the routes that reach a projection', () => {
    /**
     * A name-level call graph of src/: a function is known by its name, a
     * method by Class.method, and a call `this.field.method()` by the type of
     * the constructor parameter `field`. Reaching is a fixpoint from
     * rostersOfYear. Over-approximating a name is fine; missing a call is
     * what the expected routes below guard against.
     */
    function reachingRoutes(): { route: string; roles: string[] }[] {
      const declarations = new Map<string, Set<string>>();
      const routes: { route: string; roles: string[]; key: string }[] = [];
      const calleeNames = (body: ts.Node, fields: Map<string, string>, className: string | null): Set<string> => {
        const names = new Set<string>();
        const visit = (node: ts.Node) => {
          if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
            const callee = node.expression;
            if (ts.isIdentifier(callee)) names.add(callee.text);
            else if (ts.isPropertyAccessExpression(callee)) {
              const target = callee.expression;
              const method = callee.name.text;
              if (target.kind === ts.SyntaxKind.ThisKeyword && className) names.add(`${className}.${method}`);
              else if (ts.isPropertyAccessExpression(target) && target.expression.kind === ts.SyntaxKind.ThisKeyword) {
                const type = fields.get(target.name.text);
                if (type) names.add(`${type}.${method}`);
              } else if (ts.isIdentifier(target)) names.add(`${target.text}.${method}`);
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(body);
        return names;
      };
      const decoratorsOf = (node: ts.Node) => (ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []);
      const decoratorCall = (node: ts.Node, name: string) =>
        decoratorsOf(node)
          .map((decorator) => decorator.expression)
          .find((expression): expression is ts.CallExpression => ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && expression.expression.text === name);
      const rolesOf = (call: ts.CallExpression | undefined) =>
        call ? call.arguments.map((argument) => argument.getText().replace(/^Role\./, '')) : null;

      for (const { path, text } of files) {
        const file = ts.createSourceFile(path, text, ts.ScriptTarget.ES2021, true);
        for (const statement of file.statements) {
          if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
            declarations.set(statement.name.text, calleeNames(statement.body, new Map(), null));
          }
          if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
              if (ts.isIdentifier(declaration.name) && declaration.initializer && (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer))) {
                declarations.set(declaration.name.text, calleeNames(declaration.initializer, new Map(), null));
              }
            }
          }
          if (ts.isClassDeclaration(statement) && statement.name) {
            const className = statement.name.text;
            const fields = new Map<string, string>();
            for (const member of statement.members) {
              if (ts.isConstructorDeclaration(member)) {
                for (const parameter of member.parameters) {
                  if (ts.isIdentifier(parameter.name) && parameter.type && ts.isTypeReferenceNode(parameter.type)) {
                    fields.set(parameter.name.text, parameter.type.typeName.getText());
                  }
                }
              }
            }
            const controller = decoratorCall(statement, 'Controller');
            const classRoles = rolesOf(decoratorCall(statement, 'Roles'));
            for (const member of statement.members) {
              if (!ts.isMethodDeclaration(member) || !member.body || !ts.isIdentifier(member.name)) continue;
              const key = `${className}.${member.name.text}`;
              declarations.set(key, calleeNames(member.body, fields, className));
              const verb = ['Get', 'Post', 'Patch', 'Put', 'Delete'].find((name) => decoratorCall(member, name));
              if (controller && verb) {
                routes.push({ key, route: `${className}.${member.name.text}`, roles: rolesOf(decoratorCall(member, 'Roles')) ?? classRoles ?? [] });
              }
            }
          }
        }
      }

      const reaching = new Set(['rostersOfYear']);
      for (let grew = true; grew; ) {
        grew = false;
        for (const [name, callees] of declarations) {
          if (reaching.has(name)) continue;
          if ([...callees].some((callee) => reaching.has(callee))) {
            reaching.add(name);
            grew = true;
          }
        }
      }
      return routes.filter((route) => reaching.has(route.key)).map(({ route, roles }) => ({ route, roles }));
    }

    const reached = reachingRoutes();

    it('finds the routes it is meant to (the call graph itself works)', () => {
      const names = reached.map((entry) => entry.route);
      expect(names).toEqual(
        expect.arrayContaining([
          'OptimizationController.startJob',
          'OptimizationController.proposeRooms',
          'OptimizationController.applyRooms',
          'MasterLessonsController.create',
          'MasterLessonsController.update',
          'CalendarLessonsController.assignSubstitute',
          'CalendarLessonsController.suggestSubstitutes',
          'StaffingLoadController.load',
          'StaffingLoadController.suggestTeachers',
          'TeachingRequirementsController.create',
          'TeachingRequirementsController.update',
          'ImportController.importRequirements',
          'LunchSittingsController.place',
          'TimplanCoverageController.get',
          'YearRolloverController.rosters',
        ]),
      );
    });

    it('is exactly the routes that answer R6’s 409 (the decision, written out)', () => {
      // Some answer it only when they compute a basis: a timplanspost or an
      // import when the staffing checks run, a vikarie when behörighet is
      // asked. A parallel block's card moved on the timetable
      // (MasterLessonsController.moveBlockCard) holds every member against the
      // week's pupils as a single lesson's drag does, so it answers it where
      // the drag would. A parallel block's lessons (TeachingBlocksController.update)
      // are judged member by member as a timplanspost's are, so a lesson edit
      // of a block answers it where the post's own PATCH would, and so are
      // the four posts "Dela terminsvis i halvklass" writes
      // (TeachingRequirementsController.splitByTerm). StaffingLoadController.unstaffed reads the load input like
      // the report it is opened from, and .delivered (staffing Fas 3) reads
      // it for the planned column of the reconciliation. The staffing
      // proposal (Fas 4) reads it for every row's grade span, in propose and
      // again under apply's locks, so a rolled year two steps ahead is refused
      // there as everywhere else. SCB:s Pedagogisk personal
      // (ScbFileController.file) is the report's planned load written as
      // SCB's file, so it answers the report's 409 for the same year.
      //
      // Publicering's gates ask the timplan layers and, under a REFUSE staffing
      // mode, the load report, so a preview or a publish of a year two steps
      // ahead answers the 409 those pages answer. The old POST /calendar/publish
      // reaches them only for a school that has set a gate to REFUSE; with
      // every gate at its default WARN it asks nothing and refuses nothing.
      //
      // Vikarieplanering's board reaches a basis where a vikarie does: a
      // SUBSTITUTE decision (decide, and apply and bulk through the same
      // decision) asks behörighet through assignInTransaction, and the
      // candidates and the day proposal ask the grade span of each lesson to
      // rank behörighet. They are admin routes over published lessons of the
      // running year, so a year two steps ahead answering R6's 409 there is
      // the same answer the old vikarie PATCH gives.
      //
      // Vikarie till markerade lektioner (CoverController.substitutePreview and
      // .substitute) makes that same SUBSTITUTE decision for each ticked row,
      // the preview without writing it, so both ask behörighet through
      // assignInTransaction and answer the same 409. The preview gives each row
      // its own refusal, but not this one, which is the year's.
      //
      // Fördela veckan (CoverController.weekProposal and .weekApply) is the day
      // proposal and its apply over the days from today to Sunday, so the same
      // grade spans and the same decision, and the same 409.
      //
      // Vikariefrågan's yes (CoverRequestsTeacherController.accept) is that
      // same SUBSTITUTE decision, placed as the administrator who asked, so it
      // asks behörighet through assignInTransaction and answers the same 409.
      //
      // Vad kom in (IntakeController.read) reads a basis only when it is asked for the following läsår (prepared-year.ts):
      // that year's classes as its activation would leave them. The active year is counted as it is.
      //
      // Ny elev (PupilOnboardingController.read) reads the pupil's class of the läsår shown and counts its classmates: of the
      // active year or the one that follows it, for the latter as its activation would leave the class. A year two steps
      // ahead is said on the page (classListsRefused), not refused: the rest of the page stands.
      //
      // Vad kom in's names (IntakeController.pupils) reads the same basis for the same years as the page that counts them.
      //
      // Planerat mot timplan's pupil read for one class
      // (TimplanCoverageController.plannedPupils) reads the year's rosters as
      // the overview does and answers for one class, so it answers the 409 the
      // overview does for the same year.
      //
      // Schema som fil: the preview of an import, and its apply, hold each row
      // to the clash rule of a hand edit (MasterLessonsService.findConflicts),
      // which reads pupils through the year's basis, and read each group's
      // years for the frames, the raster and the lunch. The export reads the
      // lessons only and so asks for no basis.
      //
      // En ny lärare (V2): the preview reads the pupils through the year's basis for the clash rule, the start runs the same
      // read again before it inserts the run, and *Fortsätt* and *Ångra allt* launch the job whose steps judge with it.
      //
      // Byten och flyttar (G1): the suggestion reads the year's pupils through
      // its basis for the clash rule, the pupils' håltimmar and the frames'
      // grade spans, and the apply asks the clash rule again under its row
      // locks, so a year two steps ahead is refused there as a hand edit is. Byt plats (E5a, SwapsController.pair) reads the same snapshot
      // for the swap of two marked lessons and judges both as one move, so it answers the same 409 for the same year.
      //
      // Klasslärarens schema holds a draft to the clash rule of a hand edit
      // (MasterLessonsService.findConflicts) whenever the page asks for its
      // verdict, and the editor's own services carry it out: the teacher's
      // check, preview and publish and the administrators' list of drafts and
      // publish of a class read pupils through the year's basis, so a year two
      // steps ahead answers R6's 409 there as the hand edit does.
      //
      // Schemaförslag reaches a basis where Generera does: its start asks
      // rostersOfYear as POST jobs does, and its check and apply rebuild
      // Generera's fetch (prepareSchedule), so a year two steps ahead answers
      // R6's 409 there too.
      //
      // Analys och planering (20270130090000) reads the year's rosters the way
      // the load report does: the key figures and the cost basis count pupils
      // per teacher and per grade, the payroll basis and its file read the
      // load input beside the delivered lessons. All four are the school's
      // economy, and a year two steps ahead, or a rolled one in a school with
      // no active year, has no pupils to divide a teacher's time by, so they
      // answer the 409 StaffingLoadController.load answers for the same year.
      //
      // Förlagda poster holds each förläggning to the clash rule of a hand
      // edit (judgePlacements, MasterLessonsService.findConflicts), which
      // reads pupils through the year's basis: the dialog's view of a post's
      // rows (listOfPost) judges them, and the save (replace) judges the list
      // before it writes, so a year two steps ahead answers R6's 409 there as
      // the hand edit does. The year's list for the timplan's märke reads rows
      // only and asks for no basis. The year's week of förläggningar judges every
      // row of the year at once (boardOfYear, the page Förlägg i veckan), which
      // is the same question over every post, so it answers the same 409.
      //
      // Förlagda block judge a block's lesson as the rows of its members in the same call (judgePlacements), so the block's
      // view (listOfBlock) and its save (replace) read the same basis and answer the same 409.
      //
      // Att lägga (E4) lays a brick through the hand edit's own write (createIn and updateIn), so the lesson is judged as every hand edit is,
      // by findConflicts, which reads pupils through the year's basis: the laying (BoardTrayController.lay) answers R6's 409 for a year two
      // steps ahead as the hand edit does. The tray's own read (BoardTrayController.trayOfYear) counts posts and lessons, and reads the pupils through the year's basis for the years each group's pupils are in
      // (E15b): it catches R6's 409 and says no years, as the week of förläggningar does for the classes a teaching group brings to school, so it is listed because the walk reaches the fetch and not because it refuses.
      //
      // Lägg det som går (E7a) reads the year as the swap search reads it (readSwapData, through rostersOfYear) and judges every start it chooses by
      // the judge's own word, so its proposal (BoardFillController.propose) answers R6's 409 for a year two steps ahead, and Ta in
      // (BoardFillController.apply) lays each lesson through the tray's own write, which answers it as the laying does.
      //
      // Flera på en gång (E5b, MassEditController.edit) writes each lesson of a selection through the hand edit's own write (MasterLessonsService.updateIn),
      // which reads the year's rosters (rostersOfYear) before it judges, whatever the patch changes, so a year two steps ahead answers R6's 409
      // from the first lesson it writes, exactly as MasterLessonsController.update does. The service lets that 409 end the request (it is not one of
      // the three refusals a lesson is set aside for: mass-edit.service.spec.ts), so the transaction, the safety version and the year's lock are rolled
      // back with it and nothing is half done. The dry run reaches the same fetch and answers the same 409.
      //
      // The two ways back that no judge lays (L1b): a removal of many lessons put back (MassEditController.restore) and a version restored (ScheduleVersionsController.restore) ask which classes
      // have no lunch break on the week before and after, and read the year's rosters for that alone. They catch R6's 409 and read the classes as they stand (lesson-judge.ts lunchWorldOf), so they are
      // listed because the walk reaches the fetch and not because they refuse; a school with no lunch rule asks nothing.
      //
      // Skriv in förläggningarna (E4b) judges the year's förläggningar by the week's own call (RequirementPlacementsService.judgedYear, which reads
      // pupils through the year's basis as the hand edit's clash check does), for its preview and for its write, so a year two steps ahead
      // answers R6's 409 on both as the week of förläggningar does.
      //
      // Kontrollera veckan asks the engine about the week Generera would send, and builds it by Generera's own fetch
      // (prepareSchedule), so a year two steps ahead answers R6's 409 there as POST jobs does: a check that read a week no
      // Generera may be run for would answer about pupils the year does not have. Its question what the week would be
      // with teacher choice (askChoice) builds the same week by the same fetch, and answers the same 409 for the same year.
      // So does Föreslå bemanning's week before and after a proposal (weekOfProposal), which counts the very week the check does
      // with the proposed leads laid over it.
      //
      // The search for the choice of teachers that eases the week (lärarval F3) counts the same week, by the same fetch, for each
      // candidate it tries: its start reads the week once, and the proposal it gives reads it again to see that it is the one
      // the search counted (the basis covers the week), so both answer the same 409 for the same year. Its status, its latest
      // run and its cancel read only its own row.
      //
      // A lesson cut in two or three and two halves put together ask the class's break (E7a, lunchdomaren och datum): the cut moves where the periods begin, and the judge reads the pupils of the groups in play
      // through the year's roster basis, as a hand edit does, so a year two steps ahead answers R6's 409 there as PATCH does. Only a lesson Generera keeps asks it (a lock is the only lesson the break is read from).
      // A block's card split and its Ångra (E6-5) cut and put together as those do, and move the card as moveBlockCard does, so both answer it too.
      //
      // Återställningens kontroll (R1, ScheduleVersionsController.restoreCheck) holds the lessons of a version to the judge of a hand edit before the reader confirms the
      // restore, which reads pupils through the year's basis, so a year two steps ahead answers R6's 409 there as the hand edit does. The restore itself reads no basis.
      //
      // Åtgärdsförslag vid vägran fetches the week by Generera's own fetch too (prepareSchedule), but in the background run it starts
      // and not in the request, which answers 202 once the run it is asked about has been checked. A year the fetch then refuses (two
      // steps ahead, with a run to ask about only because it was run before it was) ends the analysis as ENGINE_FAILED, written on the
      // run, and no 409 reaches the caller: the route is listed because the walk reaches the fetch, not because it answers R6's 409.
      //
      // Lägg ett första schema (F1b): the start reads the tray (as BoardTrayController.trayOfYear does, which catches R6's 409), and the run it starts lays in the background
      // through Föreslå and Ta in, where a year two steps ahead ends the run with ROLLOVER_NOT_ACTIVATED as its code and no 409 reaches the caller. Fortsätt starts the same
      // run, and Ångra allt restores a version, which catches it: all three are listed because the walk reaches the fetch and not because they refuse.
      //
      // Pröva en överlämning (V2a) reads the year's behörigheter and load as the tjänstefördelning does (readLoadInput) and asks the clash rule of each lesson, so a year two steps
      // ahead answers R6's 409 there.
      //
      // Flytta lektionen (V1b) holds the new time to the clash rule and the board through the year's roster basis, as the klasslärare's check does, so its preview and its write
      // answer R6's 409 for a year two steps ahead, and so does the read of what stands against the moved lessons of a day, which asks the same judge (the row on
      // Dagsplanering then says that the moved time could not be checked).
      //
      // Återinsätt (L2) asks the same judge about a lesson where it stands: the question before the write (standingStops) answers the 409 too. The write itself never does: it
      // catches it and reinstates without saying what stands against the lesson, so it is listed because the walk reaches the fetch and not because it refuses.
      //
      // An extra lesson on one date (G6) is held to the judge of a moved lesson, so its preview and its write reach the same fetch and answer R6's 409 for a year two
      // steps ahead. A day without a published schedule for the class is refused before the judge is asked (EXTRA_LESSON_NOT_PUBLISHED).
      expect(reached.map((entry) => entry.route).sort()).toEqual([
        'AnalysisController.costBasis',
        'AnalysisController.keyFigures',
        'AnalysisController.payrollBasis',
        'AnalysisController.payrollFile',
        'BlockPlacementsController.listOfBlock',
        'BlockPlacementsController.replace',
        'BoardFillController.apply',
        'BoardFillController.askEngine',
        'BoardFillController.propose',
        'BoardTrayController.lay',
        'BoardTrayController.trayOfYear',
        'CalendarController.publish',
        'CalendarLessonsController.addExtra',
        'CalendarLessonsController.assignSubstitute',
        'CalendarLessonsController.move',
        'CalendarLessonsController.movedStops',
        'CalendarLessonsController.previewExtra',
        'CalendarLessonsController.previewMove',
        'CalendarLessonsController.reinstate',
        'CalendarLessonsController.standingStops',
        'CalendarLessonsController.suggestSubstitutes',
        'ClassTeacherAdminController.drafts',
        'ClassTeacherAdminController.publish',
        'ClassTeacherController.check',
        'ClassTeacherController.preview',
        'ClassTeacherController.publish',
        'CoverController.apply',
        'CoverController.bulk',
        'CoverController.candidates',
        'CoverController.decide',
        'CoverController.proposal',
        'CoverController.substitute',
        'CoverController.substitutePreview',
        'CoverController.weekApply',
        'CoverController.weekProposal',
        'CoverRequestsTeacherController.accept',
        'FirstScheduleController.continueRun',
        'FirstScheduleController.start',
        'FirstScheduleController.undo',
        'ImportController.importRequirements',
        'IntakeController.pupils',
        'IntakeController.read',
        'LessonSplitController.merge',
        'LessonSplitController.mergeCard',
        'LessonSplitController.split',
        'LessonSplitController.splitCard',
        'LunchSittingsController.place',
        'MassEditController.edit',
        'MassEditController.restore',
        'MasterLessonsController.create',
        'MasterLessonsController.judge',
        'MasterLessonsController.moveBlockCard',
        'MasterLessonsController.possible',
        'MasterLessonsController.roomChoices',
        'MasterLessonsController.update',
        'MasterLessonsController.whatFits',
        'OptimizationController.applyCandidate',
        'OptimizationController.applyKeptAnswer',
        'OptimizationController.applyRooms',
        'OptimizationController.applyStaffing',
        'OptimizationController.checkCandidates',
        'OptimizationController.proposeRooms',
        'OptimizationController.proposeStaffing',
        'OptimizationController.startCandidates',
        'OptimizationController.startJob',
        'OptimizationController.trigger',
        'PlacementWriteInController.preview',
        'PlacementWriteInController.write',
        'PublicationsController.preview',
        'PublicationsController.publish',
        'PupilOnboardingController.read',
        'RequirementPlacementsController.boardOfYear',
        'RequirementPlacementsController.listOfPost',
        'RequirementPlacementsController.replace',
        'ScbFileController.file',
        'ScheduleExchangeController.apply',
        'ScheduleExchangeController.preview',
        'ScheduleVersionsController.restore',
        'ScheduleVersionsController.restoreCheck',
        'StaffingLoadController.delivered',
        'StaffingLoadController.load',
        'StaffingLoadController.suggestTeachers',
        'StaffingLoadController.unstaffed',
        'StaffingSearchController.proposal',
        'StaffingSearchController.start',
        'StaffingWeekController.weekOfProposal',
        'SuggestionsController.start',
        'SwapsController.apply',
        'SwapsController.pair',
        'SwapsController.suggest',
        'TeacherHandoverController.continueRun',
        'TeacherHandoverController.preview',
        'TeacherHandoverController.start',
        'TeacherHandoverController.undo',
        'TeachingBlocksController.update',
        'TeachingRequirementsController.create',
        'TeachingRequirementsController.splitByTerm',
        'TeachingRequirementsController.update',
        'TimplanCoverageController.get',
        'TimplanCoverageController.plannedPupils',
        'WeekCheckController.askChoice',
        'WeekCheckController.check',
        'YearRolloverController.rosters',
      ]);
    });

    it('admits only SCHOOL_ADMIN and TEACHER on every one of them', () => {
      const wider = reached.filter((entry) => entry.roles.length === 0 || entry.roles.some((role) => !STAFF.has(role)));
      expect(wider).toEqual([]);
    });
  });
});
