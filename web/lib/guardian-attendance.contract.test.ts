import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import sv from "../messages/sv.json";

/*
 * The child's attendance: the web's mirror of the gateway's answer, held to the
 * source. lib/guardian-attendance.ts is written by hand; a mark or a field the
 * gateway adds would otherwise be drawn as a missing message or not at all.
 */

const ROOT = join(__dirname, "..", "..");
const VIEW = readFileSync(join(ROOT, "src", "guardian-attendance", "attendance-view.ts"), "utf8");
const SERVICE = readFileSync(join(ROOT, "src", "guardian-attendance", "guardian-attendance.service.ts"), "utf8");
const WEB = readFileSync(join(__dirname, "guardian-attendance.ts"), "utf8");

/** The quoted names between `start` and the next semicolon or newline that ends the union. */
const union = (source: string, start: RegExp): string[] => {
  const found = start.exec(source);
  if (!found) return [];
  const body = source.slice(found.index + found[0].length);
  return [...body.slice(0, body.indexOf(";")).matchAll(/["']([A-Z_]+)["']/g)].map((one) => one[1]!);
};

/** The field names of `export interface NAME { ... }`, in either file's spelling. */
const fields = (source: string, name: string): string[] => {
  const body = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1] ?? "";
  return [...body.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/^ {2}(\w+)\??:/gm)].map((one) => one[1]!);
};

describe("the child's attendance, the web against the gateway", () => {
  it("has the gateway's marks and a word for each in both languages", () => {
    const marks = union(VIEW, /export type AttendanceMark = /);
    expect(marks.length).toBeGreaterThan(3);
    expect(union(WEB, /export type AttendanceMark = /)).toEqual(marks);
    for (const messages of [sv, en]) expect(Object.keys(messages.childAttendance.mark).sort()).toEqual([...marks].sort());
  });

  it("has a word for each cover the gateway answers", () => {
    const covers = union(VIEW, /\n {2}cover: /);
    expect(covers).toEqual(["REPORTED", "LEAVE"]);
    for (const messages of [sv, en]) expect(Object.keys(messages.childAttendance.cover)).toEqual(covers);
  });

  it("names the views' fields as the gateway does", () => {
    for (const [mine, theirs] of [
      ["AttendanceLesson", "AttendanceLessonView"],
      ["AttendanceSums", "AttendanceSums"],
      ["AttendanceDay", "AttendanceDayView"],
      ["AttendanceMonth", "AttendanceMonthView"],
    ] as const) {
      expect(fields(WEB, mine), mine).toEqual(fields(VIEW, theirs));
      expect(fields(WEB, mine).length, mine).toBeGreaterThan(2);
    }
    expect(fields(WEB, "GuardianAttendanceSettings")).toEqual(fields(SERVICE, "GuardianAttendanceSettingsView"));
  });

  it("knows the gateway's three states", () => {
    for (const state of ["NOT_SHARED", "OF_AGE", "SHARED"]) {
      expect(SERVICE).toContain(`'${state}'`);
      expect(WEB).toContain(`state: "${state}"`);
    }
  });
});
