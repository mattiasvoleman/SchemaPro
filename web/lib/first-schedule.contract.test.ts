import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FILL_LEFT_REASONS } from "@/lib/board-fill";
import { LEFT_REASONS } from "@/lib/first-schedule";
import { PROBLEM_CODES } from "@/lib/problem-codes";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * The web's copy of Lägg ett första schema's answer is held to the gateway's (src/first-schedule), read as text, as board-fill.contract.test.ts does: a field the gateway
 * renames, a reason it adds or a code it throws is said here before the panel shows a blank.
 */
const gateway = (file: string) => readFileSync(join(__dirname, "..", "..", "src", "first-schedule", file), "utf8");
const web = readFileSync(join(__dirname, "first-schedule.ts"), "utf8");

/** The field names of an interface, in the order written. */
function fields(source: string, name: string): string[] {
  const block = new RegExp(`export interface ${name} \\{\\n([\\s\\S]*?)\\n\\}`).exec(source)?.[1];
  if (!block) throw new Error(`${name} is not in the source`);
  return block
    .split("\n")
    .map((line) => /^ {2}([a-zA-Z]+)\??:/.exec(line)?.[1])
    .filter((field): field is string => field !== undefined);
}

describe("Lägg ett första schema: the web's types are the gateway's", () => {
  it("has the view's fields, no more and no fewer", () => {
    expect(fields(web, "FirstScheduleRun").sort()).toEqual(fields(gateway("first-schedule.service.ts"), "FirstScheduleView").sort());
  });

  it("has a leftover line's fields", () => {
    expect(fields(web, "Leftover").sort()).toEqual(fields(gateway("first-schedule.steps.ts"), "Leftover").sort());
  });

  it("has a sentence for every reason the run can leave a lesson with: the proposal's and the job's own", () => {
    const steps = gateway("first-schedule.steps.ts");
    const own = [/export const NOT_TRIED = '([A-Z_]+)'/, /export const REFUSED_BRICK = '([A-Z_]+)'/, /export const BOARD_CHANGED = '([A-Z_]+)'/].map((pattern) => pattern.exec(steps)?.[1]);
    const stuck = [...steps.matchAll(/'((?:STANDING|LOCKED)_IN_THE_WAY)'/g)].map((match) => match[1]!);
    expect(own).toEqual(["NOT_TRIED", "REFUSED", "BOARD_CHANGED"]);
    expect([...new Set(stuck)].sort()).toEqual(["LOCKED_IN_THE_WAY", "STANDING_IN_THE_WAY"]);
    for (const reason of [...FILL_LEFT_REASONS, ...(own as string[]), ...stuck]) expect(LEFT_REASONS as readonly string[]).toContain(reason);
    for (const messages of [sv, en]) for (const reason of [...LEFT_REASONS, "OTHER"]) expect(messages.firstSchedule.reasons[reason as keyof typeof sv.firstSchedule.reasons]).toBeTruthy();
  });

  it("has a sentence for every code a button can be refused with, and for how a run can end badly", () => {
    const codes = gateway("first-schedule.codes.ts");
    const all = [...codes.matchAll(/export const (FIRST_SCHEDULE_[A-Z_]+) = '(FIRST_SCHEDULE_[A-Z_]+)'/g)].map((match) => match[2]!);
    expect(all.length).toBeGreaterThan(10);
    const ofARow = ["FIRST_SCHEDULE_ABANDONED", "FIRST_SCHEDULE_INTERRUPTED", "FIRST_SCHEDULE_BOARD_BUSY", "FIRST_SCHEDULE_FAILED"];
    for (const code of all.filter((code) => !ofARow.includes(code))) expect(Object.keys(PROBLEM_CODES)).toContain(code);
    for (const messages of [sv, en]) for (const code of ofARow) expect(messages.firstSchedule.failed[code as keyof typeof sv.firstSchedule.failed]).toBeTruthy();
  });

  it("says each reason the gateway refuses *Ångra allt* with", () => {
    const service = gateway("first-schedule.service.ts");
    const block = /const reason = !isLatest([\s\S]*?);\n/.exec(service)?.[0] ?? "";
    const reasons = [...block.matchAll(/'([A-Z_]+)'/g)].map((match) => match[1]!);
    expect(reasons.length).toBeGreaterThan(2);
    for (const messages of [sv, en]) {
      const sentence = messages.common.codes.FIRST_SCHEDULE_NOT_UNDOABLE;
      for (const reason of [...reasons, "MOVED_ON"]) if (!["FINISHED"].includes(reason)) expect(sentence).toContain(`${reason} {`);
    }
  });
});
