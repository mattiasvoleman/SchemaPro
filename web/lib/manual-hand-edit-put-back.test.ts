import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Lås lektioner inför omgenerering) says that a lesson put back from Parkering is locked when it is saved, and that the notice after it says so, with the
 * button Lås upp, as the notice after a drag does. That is what the page does since the button Sätt tillbaka goes through announceSaved (page.tsx, putBack): the title is putBackDone
 * and the lock sentence and the button are added when the gateway answered lockedByMove. Before it the page said only putBackDone, and the manual said so ("Efter Sätt tillbaka ...
 * säger meddelandet bara att lektionen är tillbaka i schemat"). The words are held to sv.json, and the way the page says them is read from the page, because no word of the manual
 * can show it: a page that went back to the plain saved toast would leave the manual false and every sentence in it found.
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");
const PAGE = readFileSync(join(__dirname, "..", "app", "[locale]", "(app)", "admin", "timetable", "page.tsx"), "utf8");
const from = PAGE.indexOf("const putBack = useCallback(");
const putBack = PAGE.slice(from, PAGE.indexOf("const handleDropOutside", from));

describe("anvandarmanual 5.3, Lås lektioner inför omgenerering: Sätt tillbaka", () => {
  it("says that the notice after Sätt tillbaka has the lock sentence and the button, in the page's own words, and no longer that it says only that the lesson is back", () => {
    expect(sv.timetable.putBack).toBe("Sätt tillbaka");
    expect(sv.timetable.putBackDone).toBe("{lesson} tillbaka i schemat");
    expect(sv.timetable.lockedByMove.unlock).toBe("Lås upp");
    expect(MANUAL).toContain("Meddelandet efteråt säger det: Flyttad och låst: nästa Generera lägger inte om lektionen. Efter Sätt tillbaka står det under raden om att lektionen är tillbaka i schemat.");
    expect(MANUAL).toContain("Meddelandet har en knapp, Lås upp, som tar låset av igen");
    expect(MANUAL).not.toContain("säger meddelandet bara att lektionen är tillbaka i schemat");
    expect(MANUAL).not.toContain("men lektionen är låst ändå");
  });

  it("is what the page does: Sätt tillbaka is said by announceSaved with putBackDone as its title, and not by the plain saved toast", () => {
    expect(from).toBeGreaterThan(0);
    expect(putBack).toContain("announceSaved(");
    expect(putBack).toContain('t("putBackDone"');
    expect(putBack).not.toContain("savedToast(");
  });
});
