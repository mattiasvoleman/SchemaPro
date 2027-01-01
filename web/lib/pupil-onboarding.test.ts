import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { SECTIONS, changedRows, rowKey, sectionOf, type RemainingRow } from "@/lib/pupil-onboarding";

/*
 * Ny elev's seam: the gateway says what is left and who does it (src/users/pupil-onboarding.ts); the web gives each row its
 * words and the place where it is done. A row the gateway has and the web lacks would be drawn as a key.
 */

const GATEWAY = readFileSync(join(__dirname, "..", "..", "src", "users", "pupil-onboarding.ts"), "utf8");
const WEB = readFileSync(join(__dirname, "pupil-onboarding.ts"), "utf8");

const rowsOf = (source: string) => {
  const union = /export type RemainingRow =([\s\S]*?);\n\n/.exec(source)?.[1] ?? "";
  return [...union.matchAll(/\| \{ code: ['"](\w+)['"]; area: ['"](\w+)['"]([^}]*)\}/g)].map((match) => ({
    code: match[1]!,
    area: match[2]!,
    fields: [...match[3]!.matchAll(/(\w+):/g)].map((field) => field[1]!),
  }));
};

/** The property names of an interface, its nested ones included. */
const fieldsOf = (source: string, name: string) => {
  const body = new RegExp(`export interface ${name}(?: extends \\w+)? \\{\\n([\\s\\S]*?)\\n\\}\\n`).exec(source)?.[1] ?? "";
  return [...body.replace(/\/\*\*[\s\S]*?\*\//g, "").matchAll(/(\w+)\??:/g)].map((match) => match[1]!).sort();
};

const ONE_OF_EACH: RemainingRow[] = [
  { code: "NO_CLASS", area: "PERSONAL" },
  { code: "NO_GUARDIAN", area: "PERSONAL", ended: false },
  { code: "NO_HALF", area: "PLANERING", groups: ["A"] },
  { code: "PARALLEL_GROUP", area: "PLANERING", key: "block:b1", groups: ["A", "B"] },
  { code: "PUPIL_NOT_INVITED", area: "PERSONAL" },
  { code: "GUARDIAN_NOT_INVITED", area: "PERSONAL", guardianId: "g1", name: "Gun Ek" },
  { code: "CONSENT_NOT_ASKED", area: "DRIFT", listId: "l1", title: "Foto" },
  { code: "CONSENT_NOT_RECORDED", area: "DRIFT", listId: "l1", title: "Foto" },
];

describe("what the web reads of the gateway's rows", () => {
  const gateway = rowsOf(GATEWAY);

  it("is every row, with its area and what it carries", () => {
    expect(gateway.length).toBe([...GATEWAY.matchAll(/\| \{ code: '/g)].length);
    expect(gateway.length).toBeGreaterThan(5);
    expect(rowsOf(WEB)).toEqual(gateway);
    expect(ONE_OF_EACH.map((row) => row.code)).toEqual(gateway.map((row) => row.code));
  });

  it("has the gateway's fields on the pupil, the guardian and the class", () => {
    for (const name of ["OnboardingGuardian", "OnboardingPlacement", "OnboardingDivision", "OnboardingYear"]) {
      expect(fieldsOf(GATEWAY, name).length).toBeGreaterThan(2);
      expect(fieldsOf(WEB, name)).toEqual(fieldsOf(GATEWAY, name));
    }
    const facts = fieldsOf(GATEWAY, "OnboardingFacts");
    expect(facts).toContain("consents");
    expect(fieldsOf(WEB, "PupilOnboarding")).toEqual([...facts, "remaining"].sort());
  });

  it.each([
    ["sv", sv.pupilOnboarding],
    ["en", en.pupilOnboarding],
  ])("has a sentence in %s for every row", (_language, messages) => {
    expect(Object.keys(messages.row)).toEqual(gateway.map((row) => row.code));
  });
});

describe("where a row is done", () => {
  it("is a section of the page for each but the consents, which are asked from Checklistor", () => {
    expect(ONE_OF_EACH.map(sectionOf)).toEqual(["details", "guardians", "groups", "groups", "invitations", "invitations", null, null]);
    for (const row of ONE_OF_EACH) {
      const section = sectionOf(row);
      if (section) expect(SECTIONS[section]).toMatch(/^ny-elev-/);
    }
  });

  it("is in the section whose area the row has", () => {
    const areaOf = { details: "PERSONAL", guardians: "PERSONAL", groups: "PLANERING", invitations: "PERSONAL" } as const;
    for (const row of ONE_OF_EACH) {
      const section = sectionOf(row);
      if (section) expect(row.area).toBe(areaOf[section]);
    }
  });
});

describe("what changed between two reads", () => {
  const other: RemainingRow = { code: "GUARDIAN_NOT_INVITED", area: "PERSONAL", guardianId: "g2", name: "Bo Ek" };

  it("tells one guardian, division and list from another", () => {
    expect(new Set([...ONE_OF_EACH, other].map(rowKey)).size).toBe(ONE_OF_EACH.length + 1);
  });

  it("is what went and what came", () => {
    const { gone, added } = changedRows(ONE_OF_EACH, [...ONE_OF_EACH.slice(1), other]);
    expect(gone.map(rowKey)).toEqual(["NO_CLASS"]);
    expect(added.map(rowKey)).toEqual(["GUARDIAN_NOT_INVITED:g2"]);
    expect(changedRows(ONE_OF_EACH, [...ONE_OF_EACH])).toEqual({ gone: [], added: [] });
  });
});
