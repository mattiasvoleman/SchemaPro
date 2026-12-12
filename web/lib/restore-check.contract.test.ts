import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * WHAT A RESTORE WOULD BREAK (R1, g480 L-3): the web's copy of the gateway's answer (lib/restore-check.ts) is held to the gateway's own declaration
 * (src/calendar/schedule-version-check.service.ts), read as text for the reason that the other contract tests read theirs: the web does not import the
 * gateway, and CI checks the whole repository out. The rules the check can name are the judge's, every one of which the web has words for
 * (common.codes.MASTER_LESSON_REFUSED), and the summary names the ones a school thinks of first in both languages.
 */

const ROOT = join(__dirname, "..", "..");
const GATEWAY = readFileSync(join(ROOT, "src", "calendar", "schedule-version-check.service.ts"), "utf8");
const JUDGE = readFileSync(join(ROOT, "src", "calendar", "lesson-judge.ts"), "utf8");
const WEB = readFileSync(join(__dirname, "restore-check.ts"), "utf8");
const CONTROLLER = readFileSync(join(ROOT, "src", "calendar", "schedule-versions.controller.ts"), "utf8");

/** The fields of `export interface NAME ... { ... }`, by name (one line each; comments between are skipped). */
function fieldsOf(source: string, name: string): string[] {
  const body = new RegExp(`export interface ${name}(?: extends \\w+)? \\{\\n([\\s\\S]*?)\\n\\}`).exec(source)?.[1] ?? "";
  return body.split("\n").flatMap((line) => {
    const field = /^ {2}(\w+)\??: /.exec(line);
    return field ? [field[1]!] : [];
  });
}

/** The fields of the object type of `reasons: Array<{ ... }>`. */
function reasonFields(source: string): string[] {
  const found = /reasons: Array<\{ ([^}]*) \}>;/.exec(source)?.[1] ?? /reasons: RestoreBreakReason\[\]/.exec(source)?.[0];
  return found && !found.startsWith("reasons") ? [...found.matchAll(/(\w+)\??: /g)].map((field) => field[1]!) : [];
}

const sorted = (names: readonly string[]) => [...names].sort();

describe("the web's RestoreCheck is the gateway's", () => {
  it("has the gateway's fields, each by name, in the answer and in a lesson it names", () => {
    expect(fieldsOf(GATEWAY, "RestoreCheck")).toEqual(expect.arrayContaining(["versionId", "asked", "breaking", "byReason", "listed", "truncated"]));
    expect(sorted(fieldsOf(WEB, "RestoreCheck"))).toEqual(sorted(fieldsOf(GATEWAY, "RestoreCheck")));
    expect(sorted(fieldsOf(WEB, "RestoreBreak"))).toEqual(sorted(fieldsOf(GATEWAY, "RestoreBreak")));
  });

  it("carries, for each reason, what the sentence of a refusal needs: its name, its params, and the gateway's own sentence", () => {
    expect(sorted(reasonFields(GATEWAY))).toEqual(["params", "reason", "text"]);
    expect(sorted(fieldsOf(WEB, "RestoreBreakReason"))).toEqual(["params", "reason", "text"]);
  });

  it("is asked of the route the gateway has, by the verb the gateway gives it", () => {
    expect(CONTROLLER).toMatch(/@Get\(':id\/restore-check'\)/);
    expect(WEB).toContain("`/api/v1/schedule-versions/${versionId}/restore-check`");
  });
});

describe("the reasons the check can name", () => {
  const judge = [...(/export type LessonRefusalReason =([\s\S]*?);/.exec(JUDGE)?.[1] ?? "").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/'([A-Z_]+)'/g)].map((found) => found[1]!);

  it("are the judge's, read from its declaration, minus the board's three which the judge adds by name", () => {
    expect(judge).toEqual(expect.arrayContaining(["SCHOOL_DAY", "TEACHER", "ROOM", "GROUP", "PUPILS", "AVAILABILITY", "CHANGEOVER", "OTHER_SCHOOL"]));
  });

  it("each have words in the web: every reason of the judge (the board's three included) is one the sentence of a refused lesson knows, and the summary names the ones a school thinks of first", () => {
    for (const messages of [sv, en]) {
      // The sentence of a refused lesson chooses on its reason: each reason the judge has, and the board's three it adds by name, is one it knows.
      const sentence = messages.common.codes.MASTER_LESSON_REFUSED;
      for (const reason of [...judge, "FRAME", "LUNCH", "GRADE_RULE"]) expect(sentence, reason).toContain(`${reason} {`);
      const rule = messages.timetable.versionRestoreCheckRule;
      for (const reason of ["FRAME", "LUNCH", "AVAILABILITY", "CHANGEOVER"]) expect(rule, reason).toContain(`${reason} {`);
    }
  });
});
