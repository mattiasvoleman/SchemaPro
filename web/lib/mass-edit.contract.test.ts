import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MASS_EDIT_HAS_CLASHES, MASS_EDIT_MAX, MASS_EDIT_RING_SENTENCE, MASS_EDIT_TIMED_OUT } from "@/lib/mass-edit";

/*
 * FLERA PÅ EN GÅNG (E5b): the web's mirror of the gateway's route, held to the source.
 *
 * lib/mass-edit.ts says what POST /api/v1/master-lessons/bulk takes and answers (src/calendar/mass-edit.service.ts, dto/mass-edit.dto.ts). Three things in it are
 * not the page's own and cannot be imported, and a number or a word that drifts is found by a reader as a request that is a 400 or a sentence that is not taken off:
 *
 *   - the cap on the lessons of one request (20): a selection of more is a 400 at once, and a page that allows more shows a button that cannot be answered;
 *   - the ring sentence, which the dialog takes off each lesson's message to say it once;
 *   - the codes of a request that cannot be written, and the fields of the patch, of the card's undo and of the answer.
 *
 * It reads the gateway's two files as text, as lib/suggestion-types.contract.test.ts does: the web cannot import them, and CI checks the whole repository out.
 */

const ROOT = join(__dirname, "..", "..");
const SERVICE = readFileSync(join(ROOT, "src", "calendar", "mass-edit.service.ts"), "utf8");
const DTO = readFileSync(join(ROOT, "src", "calendar", "dto", "mass-edit.dto.ts"), "utf8");
const WEB = readFileSync(join(__dirname, "mass-edit.ts"), "utf8");

/** The names of the fields of `export class NAME {` / `export interface NAME {` in `source`: a line that begins a field (two spaces, a name, `?` or `!`, `:`). */
function fieldsOf(source: string, kind: "class" | "interface", name: string): string[] {
  const body = new RegExp(`export ${kind} ${name}(?: [^{]*)? \\{\\n([\\s\\S]*?)\\n\\}`).exec(source)?.[1] ?? "";
  return [...body.matchAll(/^ {2}(\w+)[?!]?:/gm)].map((found) => found[1]!);
}

describe("lib/mass-edit.ts held to the gateway", () => {
  it("takes as many lessons as the gateway does", () => {
    const gateway = /export const MASS_EDIT_MAX_ITEMS = (\d+);/.exec(DTO)?.[1];
    expect(gateway).toBeDefined();
    expect(MASS_EDIT_MAX).toBe(Number(gateway));
  });

  it("names the codes of a request that cannot be written as the gateway does", () => {
    expect(SERVICE).toContain(`export const MASS_EDIT_HAS_CLASHES = '${MASS_EDIT_HAS_CLASHES}';`);
    expect(SERVICE).toContain(`export const MASS_EDIT_TIMED_OUT = '${MASS_EDIT_TIMED_OUT}';`);
  });

  it("takes off a lesson's message the very sentence the gateway puts on a lesson in a ring", () => {
    const gateway = /export const MASS_EDIT_RING_SENTENCE =\s*'([^']*)';/.exec(SERVICE)?.[1];
    expect(gateway).toBeDefined();
    expect(MASS_EDIT_RING_SENTENCE).toBe(gateway);
  });

  it("has the fields of the patch, of what a card's undo says and of the answer that the gateway has, and the ones it leaves out are named", () => {
    // The patch and the card's words are the request: every field the page names is the gateway's, and the gateway has no field the page lacks.
    expect(fieldsOf(WEB, "interface", "MassEditPatch").sort()).toEqual(fieldsOf(DTO, "class", "MassEditPatchDto").sort());
    expect(fieldsOf(WEB, "interface", "MassEditCard").sort()).toEqual(fieldsOf(DTO, "class", "MassEditCardDto").sort());
    expect(fieldsOf(WEB, "interface", "MassEditBody").sort()).toEqual(fieldsOf(DTO, "class", "MassEditDto").sort());
    expect(fieldsOf(WEB, "interface", "MassEditItem").sort()).toEqual(fieldsOf(DTO, "class", "MassEditItemDto").sort());
    // The answer: what the page reads is the gateway's. A lesson's `lockedLessonIds` and `followedLessonIds` (what a card's move locked and took along) are said for the undo, which
    // comes in the answer's own `undo`, and are not read by the page.
    expect(fieldsOf(WEB, "interface", "MassEditAnswer").sort()).toEqual(fieldsOf(SERVICE, "interface", "MassEditResult").sort());
    expect(fieldsOf(WEB, "interface", "MassEditLesson").sort()).toEqual(fieldsOf(SERVICE, "interface", "MassEditLessonOutcome").filter((field) => !["lockedLessonIds", "followedLessonIds"].includes(field)).sort());
  });

  it("has the statuses the gateway answers a lesson with", () => {
    const gateway = /export type MassEditStatus = ([^;]*);/.exec(SERVICE)?.[1] ?? "";
    const web = /status: ([^;]*);/.exec(WEB)?.[1] ?? "";
    const words = (text: string) => [...text.matchAll(/['"]([A-Z]+)['"]/g)].map((found) => found[1]!).sort();
    expect(words(web)).toEqual(words(gateway));
    expect(words(gateway)).toEqual(["APPLIED", "PARKED", "REFUSED"]);
  });
});
