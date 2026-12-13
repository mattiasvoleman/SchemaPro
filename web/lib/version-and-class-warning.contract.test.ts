import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Two shapes the web writes down by hand from the gateway's answer, where openapi.json says only "object" (g647 F6, g665 I-5): a lesson of a schedule version, whose `id` and `splitOfId` are
 * what draws the band a lesson was cut into, and the week's warning about a class. Read from the two sources, so a name or an optionality that changes on one side fails here.
 */
const gateway = (path: string) => readFileSync(join(__dirname, "../../src", path), "utf8");
const web = (path: string) => readFileSync(join(__dirname, path), "utf8");

/** The members of an interface: name -> `optional|type text`, the type squeezed and in one quote style. */
function members(source: string, name: string): Map<string, string> {
  const file = ts.createSourceFile("x.ts", source, ts.ScriptTarget.Latest, true);
  const found = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      for (const member of node.members) {
        if (ts.isPropertySignature(member)) found.set(member.name.getText(file), `${member.questionToken ? "?" : ""}${member.type!.getText(file).replace(/\s+/g, " ").replace(/'/g, '"')}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  expect(found.size, `no interface ${name}`).toBeGreaterThan(0);
  return found;
}

describe("a lesson of a schedule version", () => {
  const theirs = members(gateway("calendar/schedule-versions.service.ts"), "VersionLesson");
  const ours = members(web("queries.ts"), "VersionLesson");

  it.each(["id", "splitOfId"])("says %s as the gateway does", (name) => {
    expect(theirs.get(name)).toBeDefined();
    expect(ours.get(name)).toBe(theirs.get(name));
  });

  it("has no field the gateway does not say", () => {
    expect([...ours.keys()].filter((name) => !theirs.has(name))).toEqual([]);
  });
});

describe("the warning about a class", () => {
  const theirs = members(gateway("requirement-placements/placement-warnings.ts"), "ClassWarning");
  const ours = members(web("requirement-placements.ts"), "ClassWarning");

  it("has the gateway's fields, with the gateway's one code", () => {
    expect([...ours.keys()].sort()).toEqual([...theirs.keys()].sort());
    expect(ours.get("code")).toBe(theirs.get("code"));
    expect(ours.get("refuses")).toBe(theirs.get("refuses"));
    expect(ours.get("classId")).toBe(theirs.get("classId"));
  });
});
