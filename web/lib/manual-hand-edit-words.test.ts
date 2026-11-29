import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3) in the places where its new text said something other than the page or the gateway: the order of the rooms in Salar för den här tiden (the lesson's
 * own room, then rooms of the kind of the lesson's OWN room, src/calendar/room-choices.ts: `sameTypeAsOwn`, roomsByFit), the row under the lock switch that a moved lesson gets (motor.kept.MOVED), and Lås upp on a lesson made by hand.
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

describe("anvandarmanual 5.3: smaller words", () => {
  it("says a klick in the neuter", () => {
    expect(MANUAL).not.toContain("En vanlig klick");
    expect(MANUAL).toContain("Ett vanligt klick, som trycker och släpper direkt, frågar ingenting");
  });

  it("orders the rooms by the kind of the lesson's own room, not by the kind of the subject", () => {
    expect(MANUAL).not.toContain("sedan en av ämnets sort");
    expect(MANUAL).toContain("sedan en av samma sort som lektionens egen sal");
  });

  it("names the row of a moved lesson under the lock switch, and that Lås upp does not free a lesson made by hand", () => {
    expect(sv.timetable.motor.kept.MOVED).toContain("Spara låser en flyttad lektion");
    expect(MANUAL).toContain("Spara låser en flyttad lektion");
    expect(MANUAL).toContain("en lektion som är handgjord får Generera inte att lägga om genom att du låser upp den");
  });
});
