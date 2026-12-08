import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The sentences of a refusal are fetched once on /admin/timetable. The page's lesson dialogs are fetched as one chunk right after it mounts (components/schedule/lesson-dialogs.ts), and what they import
 * (form-field, publication-messages) takes lib/api-error-text.ts and its tables with it. A chunk Turbopack makes on request copies what the page does not carry, so a second `import("@/lib/api-error-text")`
 * from the page's hooks was a second chunk with a second copy of the module: measured on the production build, 4,3 KB gzipped more downloaded by every visit to the page (the gate counts the first load
 * only and does not see it). The two hooks that tell a refusal therefore take the sentence from the chunk the page fetches anyway; a bundle cannot be measured in a unit test, so the source says it.
 */
const web = resolve(__dirname, "..");
const source = (path: string) => readFileSync(join(web, path), "utf8");

describe("the sentence of a refusal on the timetable page comes in the dialogs' chunk, not in a chunk of its own", () => {
  it.each(["app/[locale]/(app)/admin/timetable/use-undoable-edits.ts", "app/[locale]/(app)/admin/timetable/use-lunch-edits.ts"])("%s asks for it from the loader of the lesson dialogs", (path) => {
    expect(source(path)).toMatch(/useApiErrorText\(tCommon, tCommon\("error"\), loadLessonDialogs\)/);
  });

  it("is handed out by that chunk", () => {
    expect(source("components/schedule/lesson-dialogs.ts")).toMatch(/export \{ apiErrorText \} from "@\/lib\/api-error-text";/);
  });
});
