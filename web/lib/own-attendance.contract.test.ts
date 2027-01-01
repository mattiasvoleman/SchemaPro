import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attendedIn } from "./own-attendance";

/*
 * The pupil's own attendance: the web's mirror of the gateway's answer, held to
 * the source. The types in lib/own-attendance.ts are written by hand; a field
 * the gateway adds or renames would otherwise be drawn as nothing. The months
 * are the guardian's, held to the source beside them.
 */

const SERVICE = readFileSync(join(__dirname, "..", "..", "src", "attendance", "student-attendance.service.ts"), "utf8");
const WEB = readFileSync(join(__dirname, "own-attendance.ts"), "utf8");

/** The fields of `export interface OwnAttendanceYear { ... }` with what each holds, comments left out. */
const fields = (source: string): string[] => {
  const body = /export interface OwnAttendanceYear \{([\s\S]*?)\n\}/.exec(source)?.[1]?.replace(/\/\*[\s\S]*?\*\//g, "") ?? "";
  return [...body.matchAll(/^ {2}(\w+\??: .*);$/gm)].map((one) => one[1]!.replace("AttendanceMonthView", "AttendanceMonth"));
};

describe("the pupil's own attendance, the web against the gateway", () => {
  it("names the answer's fields as the gateway does, and what they hold", () => {
    expect(fields(WEB)).toEqual(fields(SERVICE));
    expect(fields(WEB)).toEqual([
      "year: { id: string; name: string; from: string; to: string } | null",
      "years: Array<{ id: string; name: string }>",
      "purgedBefore: string | null",
      "marked: number",
      "attended: number",
      "months: AttendanceMonth[]",
    ]);
  });

  it("counts a late arrival as being there, and an absence of either kind as not", () => {
    const lesson = (mark: "ABSENT" | "EXCUSED" | "LATE") => ({ start: "08:00", end: "08:45", subject: "Bild", mark, cover: null });
    const sums = null;
    expect(
      attendedIn({
        month: "2026-10",
        lessons: 9,
        unreported: 0,
        sums,
        days: [
          { date: "2026-10-13", sums, lessons: [lesson("ABSENT"), lesson("LATE")] },
          { date: "2026-10-12", sums, lessons: [lesson("EXCUSED")] },
        ],
      }),
    ).toBe(7);
  });
});
