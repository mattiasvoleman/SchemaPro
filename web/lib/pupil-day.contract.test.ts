import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** One lesson of a pupil's day is the gateway's shape (GET attendance/pupils/:id), written out on both sides. */
const fieldsOf = (path: string[], name = "PupilDayLesson") => {
  const text = readFileSync(join(__dirname, "..", "..", ...path), "utf8");
  const body = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(text);
  return [...(body?.[1] ?? "").matchAll(/^ {2}([A-Za-z]+)\??:/gm)].map((match) => match[1]).sort();
};

describe("PupilDayLesson", () => {
  it("has the gateway's fields and no other", () => {
    const gateway = fieldsOf(["src", "attendance", "attendance.service.ts"]);
    expect(gateway).toContain("registerMissing");
    expect(gateway).toContain("onRoster");
    expect(fieldsOf(["web", "lib", "pupil-day.ts"])).toEqual(gateway);
  });

  it("is answered in the gateway's shape", () => {
    const gateway = fieldsOf(["src", "attendance", "attendance.service.ts"], "PupilDayResult");
    expect(gateway).toEqual(["classSince", "lessons"]);
    expect(fieldsOf(["web", "lib", "pupil-day.ts"], "PupilDayResult")).toEqual(gateway);
  });
});
