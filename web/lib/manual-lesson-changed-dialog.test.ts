import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Justera enskilda lektioner) says what a colleague's change is in the way of. The gateway compares the fields a write sets (changedSince,
 * src/calendar/lesson-expectation.ts), and the dialog's save sets every field it holds, the lock among them (page.tsx, doSaveEdit): a lock a colleague set meanwhile
 * stops that save, and does not stop a drag, which sets day and times only. And the words for what the lesson has become (lib/lesson-changed.ts) tell a changed week
 * as "day and time" (WHEN) and a changed co-teacher as "teacher", which the manual says so that the reader is not surprised by a sentence that looks like their own.
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

describe("anvandarmanual 5.3: what a colleague's change is in the way of", () => {
  it("names a lock set meanwhile as in the way of the dialog's save and not of a drag", () => {
    expect(MANUAL).toContain("ett lås medan du drar lektionen till en annan tid");
    expect(MANUAL).toContain("flyttar lektionen i dialogen medan en kollega låser den");
  });

  it("says that a changed week is told as day and time, and a changed co-teacher as teacher", () => {
    expect(MANUAL).toContain("Ändrade veckor eller datum står också som dag och tid, och en ändrad medlärare som lärare");
    // The sentence the page builds for it, which has no word for weeks.
    expect(sv.timetable.changed.when).toBe("{day} {start}–{end}");
  });
});
