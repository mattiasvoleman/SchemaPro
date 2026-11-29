import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import { apiErrorText, type ProblemLookup } from "@/lib/api-error-text";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Justera enskilda lektioner) says what a reader sees when somebody else has removed the lesson they have open. A lesson that is gone
 * BEFORE the save is a 404 from the gateway ("Master lesson not found.", src/calendar/master-lessons.service.ts), which the page says as it says every 404;
 * the sentence "tagits bort av någon annan" is the page's only when the lesson is gone when it reads the lesson again after a refused write (lib/lesson-changed.ts).
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");
const common = createTranslator({ locale: "sv", messages: sv, namespace: "common" }) as unknown as ProblemLookup;
const gone = Object.assign(new Error("Master lesson not found."), { name: "ApiError", status: 404 });

describe("anvandarmanual 5.3: a lesson somebody else has removed", () => {
  it("says what the page says for a lesson that is gone before the save", () => {
    expect(MANUAL).toContain(apiErrorText(gone, common));
  });

  it("keeps the page's sentence for a lesson gone after a refused write, and says that this is the case that has it", () => {
    expect(MANUAL).toContain(sv.timetable.changed.gone);
    expect(MANUAL).toContain("står bara när lektionen tas bort efter att sparandet nekats");
  });
});
