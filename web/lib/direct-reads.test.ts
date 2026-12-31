import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/*
 * The läslogg: every read of another person's row in these tables goes through the gateway,
 * which records who read what. Two migrations then take PostgREST's `authenticated` role off other
 * people's rows in them (20261026100000 the first six, 20261028090000 the staff and timplan
 * tables), and the post's periods are closed so from their start (20261022120000), so a direct
 * read that slips back into the web would not leak anything — it would come
 * back empty, and the page would show a school without pupils, a class without attendance or a
 * staff without posts, as if that were the data. No type and no other test sees that; this one does.
 *
 * One direct read stays, of the caller's own row: lib/auth.ts reads the session's profile by its
 * authId. It is named here with the filter that makes it an own-row read, so it cannot widen
 * without this test failing. A pupil's own marks, once read the same way, go through the gateway
 * too: nothing in the web or the app reads AttendanceRecords directly.
 *
 * A read the sources do not spell out would slip past a search for names, so that fails as well:
 * a table that is not written as a plain string where it is asked for, a hand-made request to
 * PostgREST (rest/v1), and a realtime subscription that does not name a table.
 */
const WEB = path.resolve(__dirname, "..");
const TABLES = [
  "Users",
  "AttendanceRecords",
  "AbsenceReports",
  "LeaveRequests",
  "GuardianStudents",
  "StudentGroupMembers",
  "TeacherAbsences",
  "TeacherAbsenceCovers",
  "TeacherEmployments",
  "TeacherEmploymentLogs",
  "TeacherEmploymentPeriods",
  "TeacherDuties",
  "StudentEnrollments",
  "TimplanStatements",
  "Ss12000SyncChanges",
  /*
   * The generator's runs (20261123090100): their policies are the API role's
   * alone since a run's refusal can name a teacher's deltid, which the
   * gateway masks per reader at the read (Lärarens dag). /admin/generate
   * reads them through /api/v1/optimization/jobs; a direct read would come
   * back empty and draw a school that has never generated.
   */
  "OptimizationJobs",
];
const NAMES = TABLES.join("|");

/**
 * An embed in another table's select — `student:Users!AttendanceRecords_studentId_schoolId_fkey(…)`
 * reads Users rows just the same.
 */
const EMBED = new RegExp(String.raw`["'\x60\s,:(](${NAMES})(?:![A-Za-z_]+)*\(`, "g");

interface Read {
  file: string;
  table: string;
  /** The exported function or const the read sits in. */
  within: string | null;
  /** The statement from the read to its semicolon, whitespace collapsed. */
  statement: string;
}

/** A way to a table that the scan cannot follow to a name. */
interface Unfollowed {
  file: string;
  within: string | null;
  how: "from" | "selectAll" | "rest" | "realtime";
  code: string;
}

/**
 * Not the web's own sources: its tests and what a build or a test run leaves, at the top of web
 * only (a page may well be called one of these). Every other folder is read, so a new one is too.
 */
const NOT_SOURCES = new Set(["e2e", "coverage", "test-results", "playwright-report", "blob-report", "out", "dist", "build"]);

function sourceFiles(dir: string, skip: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // Dot-folders hold the build (.next) and the tools' own files.
    if (entry.name === "node_modules" || entry.name.startsWith(".") || skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.([cm]?js|jsx|ts|tsx)$/.test(entry.name) && !/\.test\.[a-z]+$/.test(entry.name) && !entry.name.endsWith(".d.ts"))
      out.push(full);
  }
  return out;
}

function enclosingExport(text: string, index: number): string | null {
  let name: string | null = null;
  for (const m of text
    .slice(0, index)
    .matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function\s+|const\s+)(\w+)/g)) {
    name = m[1];
  }
  return name;
}

const literalText = (node: ts.Node | undefined): string | null =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;

/**
 * What one source reads of these tables: `.from("Users")`, the paging helper
 * `selectAll<Person>("Users", …)` of lib/queries.ts, a realtime subscription and an embed; and
 * every way to a table it cannot follow.
 */
function scan(file: string, text: string): { reads: Read[]; unfollowed: Unfollowed[] } {
  const reads: Read[] = [];
  const unfollowed: Unfollowed[] = [];
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);

  const read = (table: string, at: number) => {
    const end = text.indexOf(";", at);
    reads.push({
      file,
      table,
      within: enclosingExport(text, at),
      statement: text.slice(at, end === -1 ? undefined : end).replace(/\s+/g, " "),
    });
  };
  const lost = (how: Unfollowed["how"], node: ts.Node) => {
    unfollowed.push({
      file,
      within: enclosingExport(text, node.getStart(source)),
      how,
      code: node.getText(source).replace(/\s+/g, " "),
    });
  };
  /** A table asked for by `argument`: a read if it names one of these, lost if it is not written out. */
  const asked = (how: Unfollowed["how"], argument: ts.Node | undefined, at: number, node: ts.Node) => {
    const table = literalText(argument);
    if (table === null) lost(how, node);
    else if (TABLES.includes(table)) read(table, at);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : null;
      const at = ts.isPropertyAccessExpression(callee) ? callee.name.getStart(source) - 1 : node.getStart(source);
      // Array.from, Buffer.from: a constructor's own, not a client's.
      const ofConstructor =
        ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && /^[A-Z]/.test(callee.expression.text);
      if (method === "from" && ts.isPropertyAccessExpression(callee) && !ofConstructor) {
        asked("from", node.arguments[0], at, node);
      }
      if (method === "selectAll") asked("selectAll", node.arguments[0], at, node);
      if (method === "on" && literalText(node.arguments[0]) === "postgres_changes") {
        const filter = node.arguments[1];
        const table =
          filter && ts.isObjectLiteralExpression(filter) && !filter.properties.some(ts.isSpreadAssignment)
            ? filter.properties.find(
                (property): property is ts.PropertyAssignment =>
                  ts.isPropertyAssignment(property) && property.name.getText(source) === "table",
              )
            : undefined;
        asked("realtime", table?.initializer, at, node);
      }
    }
    // The same subscription asked for through the client's own constant.
    if (ts.isPropertyAccessExpression(node) && node.name.text === "POSTGRES_CHANGES") lost("realtime", node);
    if (
      (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) &&
      node.text.includes("rest/v1")
    ) {
      lost("rest", node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const m of text.matchAll(EMBED)) read(m[1], m.index ?? 0);
  return { reads, unfollowed };
}

function allSources(): Array<{ file: string; text: string }> {
  return sourceFiles(WEB, NOT_SOURCES).map((full) => ({ file: path.relative(WEB, full), text: readFileSync(full, "utf8") }));
}

/** The own-row reads that stay direct, and the filter that makes each one. */
const OWN_ROW_READS = [
  { file: "lib/auth.ts", table: "Users", within: "getSession", filter: '.eq("authId", user.id)' },
];

const isOwnRowRead = (read: Read) =>
  OWN_ROW_READS.some(
    (own) => own.file === read.file && own.table === read.table && own.within === read.within,
  );

/** What cannot be followed and is harmless, each named with its code: another in the same function fails. */
const KNOWN_UNFOLLOWED: Unfollowed[] = [
  // The paging helper itself. Every call of it names its table, and is read here by that name.
  { file: "lib/queries.ts", within: "selectAll", how: "from", code: "supabase.from(table)" },
  // Not a request: the browser client's fetch looks whether one is PostgREST's, to name the school.
  { file: "utils/supabase/client.ts", within: "fetchNamingTheSchool", how: "rest", code: '"/rest/v1/"' },
];

describe("the läslogg's tables are read through the gateway", () => {
  const scanned = allSources().map(({ file, text }) => ({ file, ...scan(file, text) }));
  const tables = (source: string) => scan("x.ts", source).reads.map((read) => read.table);
  const lostBy = (source: string) => scan("x.ts", source).unfollowed.map((one) => one.how);

  it("finds each form of a direct read, so a pass is not a scan that matched nothing", () => {
    const forms = [
      'supabase.from("LeaveRequests").select("id")',
      "supabase\n  .from('GuardianStudents')\n  .select('id')",
      'supabase\n  .from(\n    "AttendanceRecords",\n  )\n  .select("id")',
      'selectAll<Person>(\n  "Users",\n  "id, firstName",\n  "lastName",\n)',
      '.select("studentId, student:Users!AttendanceRecords_studentId_schoolId_fkey!inner(studentGroupId)")',
      '.select("id, members:StudentGroupMembers(studentId)")',
      'supabase.from("TeacherEmployments").select("userId, employmentPercent")',
      'channel.on("postgres_changes", { event: "*", schema: "public", table: "AttendanceRecords" }, draw)',
    ];
    expect(forms.map(tables)).toEqual([
      ["LeaveRequests"],
      ["GuardianStudents"],
      ["AttendanceRecords"],
      ["Users"],
      ["Users"],
      ["StudentGroupMembers"],
      ["TeacherEmployments"],
      ["AttendanceRecords"],
    ]);
    // A table whose name merely starts like one of these is not one of them.
    expect(tables('supabase.from("UsersArchive")')).toEqual([]);
    expect(tables('supabase.from("TeacherDutySlots")')).toEqual([]);
  });

  it("finds each way to a table whose name it cannot read", () => {
    const forms = [
      'const TABLE = "AttendanceRecords"; supabase.from(TABLE).select("id")',
      'supabase.from("AttendanceRecords" as const).select("id")',
      "supabase.from(`Attendance${suffix}`)",
      'selectAll<Person>(table, "id", "id")',
      "fetch(`${url}/rest/v1/AttendanceRecords?select=id`)",
      'fetch(url + "/rest/v1/AttendanceRecords")',
      'channel.on("postgres_changes", { event: "*", schema: "public" }, draw)',
      'channel.on("postgres_changes", filter, draw)',
      "channel.on(REALTIME_LISTEN_TYPES.POSTGRES_CHANGES, filter, draw)",
    ];
    expect(forms.map(lostBy)).toEqual([
      ["from"],
      ["from"],
      ["from"],
      ["selectAll"],
      ["rest"],
      ["rest"],
      ["realtime"],
      ["realtime"],
      ["realtime"],
    ]);
    // What merely shares a name with these is left alone.
    expect(scan("x.ts", 'Array.from(rows); Buffer.from(bytes); labels.channel(entry); emitter.on("change", draw)')).toEqual({
      reads: [],
      unfollowed: [],
    });
  });

  it("reads every folder of the web, its tests aside", () => {
    const top = new Set(scanned.map(({ file }) => file.split(path.sep)[0]));
    for (const name of ["app", "components", "i18n", "lib", "utils", "proxy.ts"]) expect(top).toContain(name);
    expect(top).not.toContain("e2e");
    expect(top).not.toContain("node_modules");
  });

  it("no web source reaches a table in a way the scan cannot follow", () => {
    const lost = scanned.flatMap(({ unfollowed }) => unfollowed).sort((a, b) => a.file.localeCompare(b.file));
    expect(lost).toEqual(KNOWN_UNFOLLOWED);
  });

  it("no web source reads another person's row in the läslogg's tables from PostgREST", () => {
    const direct = scanned
      .flatMap(({ reads }) => reads)
      .filter((read) => !isOwnRowRead(read))
      .map((read) => `${read.file} (${read.within ?? "module"}): ${read.table}`);
    expect(direct).toEqual([]);
  });

  it("the direct read left is there once, filtered to the caller's own row", () => {
    const reads = scanned.flatMap((one) => one.reads).filter(isOwnRowRead);
    for (const own of OWN_ROW_READS) {
      const found = reads.filter((read) => read.file === own.file && read.within === own.within);
      // Exactly one: a second read in the same function would ride on this exemption.
      expect(found.map((read) => read.table), `${own.file} ${own.within}`).toEqual([own.table]);
      expect(found[0]?.statement, `${own.file} ${own.within}`).toContain(own.filter);
    }
  });

  it("the app reads no attendance from PostgREST either", () => {
    const app = path.resolve(WEB, "..", "mobile", "src");
    const sources = sourceFiles(app).map((full) => ({ file: path.relative(app, full), text: readFileSync(full, "utf8") }));
    // The app's sources are there to be read, so a pass is not a scan of nothing.
    expect(sources.length).toBeGreaterThan(50);
    expect(sources.flatMap(({ file, text }) => scan(file, text).reads).filter((read) => read.table === "AttendanceRecords")).toEqual([]);
  });
});
