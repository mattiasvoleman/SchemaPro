import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every change a reader makes to the room and the subject form goes through `edit`, which takes back the sentence at the field that changed (g427 L-2): a handler that sets the form
 * itself leaves the sentence at a field the reader has corrected. The pages' tests draw the sentence and take it back for one field each; this holds the rest of the handlers to
 * the same helper by reading the source. `setForm(` is called three times in each page: by `edit`, and by the two functions that open the dialog (an empty form, a form of a row).
 */
const ADMIN = join(__dirname, "..", "app", "[locale]", "(app)", "admin");

describe("the room and subject forms", () => {
  it.each(["rooms", "subjects"])("%s: setForm is called by edit and by the two that open the dialog, and by no handler", (page) => {
    const source = readFileSync(join(ADMIN, page, "page.tsx"), "utf8");
    expect(source.match(/setForm\(/g)).toHaveLength(3);
    expect(source).toMatch(/const edit = \(patch: Partial<\w+Form>\) => \{\s*setForm\(\(current\) => \(\{ \.\.\.current, \.\.\.patch \}\)\);\s*setCorrected\(\(now\) => new Set\(\[\.\.\.now, \.\.\.Object\.keys\(patch\)\]\)\);/);
  });
});
