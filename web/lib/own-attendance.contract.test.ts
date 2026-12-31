import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * The pupil's own attendance: the web's mirror of the gateway's answer, held to
 * the source. The types in lib/types.ts are written by hand; a field the
 * gateway adds or renames would otherwise be drawn as a dash.
 */

const SERVICE = readFileSync(join(__dirname, "..", "..", "src", "attendance", "student-attendance.service.ts"), "utf8");
const WEB = readFileSync(join(__dirname, "types.ts"), "utf8");

/** The field names of `export interface NAME { ... }`, and those of its `lesson` object. */
const fields = (source: string, name: string): { own: string[]; lesson: string[] } => {
  const body = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1]?.replace(/\/\*[\s\S]*?\*\//g, "") ?? "";
  const inline = /lesson: \{([^}]*)\}/.exec(body)?.[1] ?? "";
  return {
    own: [...body.matchAll(/^ {2}(\w+)\??:/gm)].map((one) => one[1]!),
    lesson: [...inline.matchAll(/(\w+)\??:/g)].map((one) => one[1]!),
  };
};

describe("the pupil's own attendance, the web against the gateway", () => {
  it("names the answer's fields as the gateway does", () => {
    expect(fields(WEB, "OwnAttendance")).toEqual(fields(SERVICE, "OwnAttendance"));
    expect(fields(WEB, "OwnAttendance").own).toEqual(["purgedBefore", "records"]);
    expect(fields(WEB, "OwnAttendanceRecord")).toEqual(fields(SERVICE, "OwnAttendanceRecord"));
    expect(fields(WEB, "OwnAttendanceRecord")).toEqual({ own: ["status", "lesson"], lesson: ["date", "startsAt", "endsAt", "subject"] });
  });
});
