import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SUBSTITUTE_ROWS_MAX } from "@/lib/cover-types";

/*
 * Vikarie till markerade: the page's answer types have the fields the gateway's preview answers, field for field, and both cap a write at the same
 * number of rows.
 */
const ROOT = join(__dirname, "..", "..");
const SERVICE = readFileSync(join(ROOT, "src", "cover", "cover-substitute.service.ts"), "utf8");
const DTO = readFileSync(join(ROOT, "src", "cover", "dto", "cover.dto.ts"), "utf8");
const TYPES = readFileSync(join(ROOT, "web", "lib", "cover-types.ts"), "utf8");

/** The names of an interface's own fields, its comments left out; a nested object counts as its one field. */
function fieldsOf(source: string, name: string): string[] {
  const found = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(source);
  expect(found, name).not.toBeNull();
  const flat = found![1]!.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{[^{}]*\}/g, "");
  return [...flat.matchAll(/(?:^|[;\n])\s*(\w+)\??:/g)].map((match) => match[1]!).sort();
}

describe("the preview of one substitute for the ticked lessons", () => {
  it.each([
    ["SubstitutePreview", "SubstitutePreview"],
    ["SubstituteRowView", "SubstituteRow"],
    ["SubstituteCandidate", "SubstituteCandidate"],
  ])("answers what the page's type holds (%s)", (gateway, page) => {
    expect(fieldsOf(TYPES, page)).toEqual(fieldsOf(SERVICE, gateway));
  });

  it("says what a row has today with the gateway's fields", () => {
    const current = /current: \{([\s\S]*?)\} \| null;/.exec(TYPES.slice(TYPES.indexOf("export interface SubstituteRow {")));
    expect(current).not.toBeNull();
    const named = [...current![1]!.matchAll(/(\w+):/g)].map((match) => match[1]!).sort();
    expect(named).toEqual(fieldsOf(SERVICE, "SubstituteRowCurrent"));
  });

  it("takes as many rows as the gateway", () => {
    expect(new RegExp(`export const SUBSTITUTE_ROWS_MAX = (\\d+);`).exec(DTO)?.[1]).toBe(String(SUBSTITUTE_ROWS_MAX));
  });
});
