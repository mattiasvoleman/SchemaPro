import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DAY_MOVE_NOTICES, DAY_MOVE_RULES, DAY_MOVE_STOP_KINDS } from "./day-move";

/** The dialog has a sentence for everything the gateway can answer: the lists are held to the gateway's source. */

const source = (path: string): string => readFileSync(join(__dirname, "../../src", path), "utf8");
const literals = (text: string): string[] => [...text.matchAll(/'([A-Z_]+)'/g)].map((match) => match[1]!);
const declared = (text: string, pattern: RegExp): string[] => literals(pattern.exec(text)![1]!);

describe("day move", () => {
  const rules = source("calendar/day-move-rules.ts");

  it("knows every kind of stop", () => {
    const conflicts = declared(source("class-teacher/class-teacher.types.ts"), /export interface ConflictView \{\s*kind: ([^;]+);/);
    const own = declared(rules, /kind: ConflictView\['kind'\] \|([^;]+);/);
    expect([...DAY_MOVE_STOP_KINDS].sort()).toEqual([...conflicts, ...own].sort());
  });

  it("knows every notice and every rule that may be passed", () => {
    expect([...DAY_MOVE_NOTICES]).toEqual(declared(rules, /export type DayMoveNotice =([^;]+);/));
    expect([...DAY_MOVE_RULES]).toEqual(declared(source("calendar/lesson-exemption.ts"), /EXEMPTABLE_RULES = \[([^\]]+)\]/));
  });
});
