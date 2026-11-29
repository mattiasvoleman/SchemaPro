import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Lås lektioner inför omgenerering) says that the notice after a move by hand is "Flyttad och låst" with the button Lås upp. A lesson put back from
 * Parkering with the button Sätt tillbaka is locked by the gateway as any move is (locksByMove: `lesson.isParked`, master-lessons.lock-at-move.spec.ts), but the page says
 * only `putBackDone` for it (page.tsx, putBack: savedToast with no lock note), without the button. The manual says what the page says.
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

describe("anvandarmanual 5.3, Lås lektioner inför omgenerering: Sätt tillbaka", () => {
  it("says that Sätt tillbaka locks the lesson without the notice of the lock, in the page's own words for what it does say", () => {
    expect(sv.timetable.putBack).toBe("Sätt tillbaka");
    expect(sv.timetable.putBackDone).toBe("{lesson} tillbaka i schemat");
    expect(MANUAL).toContain("Efter Sätt tillbaka på Parkering säger meddelandet bara att lektionen är tillbaka i schemat");
  });
});
