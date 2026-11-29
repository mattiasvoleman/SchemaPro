import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Lägg det som går, Lägg ändå) says what ends an exemption. The gateway ends it when the day, the clock, the date window (Från och med, Till och
 * med), the lock or the parking changes (placementChanged in src/calendar/lesson-judge.ts and the trigger MasterLessons_exemption_ends, 20270307090000): it compares the
 * dates and not the weekly pattern, so a lesson put on odd weeks keeps the exemption it stands on, which is for its day and its clock. The dialog calls the pattern "Veckor".
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

describe("anvandarmanual 5.3, Lägg ändå: what ends the exemption", () => {
  it("names the date window and not the weekly pattern, which the dialog calls Veckor", () => {
    expect(sv.timetable.recurrenceLabel).toBe("Veckor");
    expect(sv.timetable.periodFrom).toBe("Från och med");
    expect(MANUAL).not.toContain("Flyttas lektionen, får den andra veckor, låses den upp eller parkeras den upphör undantaget");
    expect(MANUAL).toContain("Ändrar du bara Veckor (udda eller jämna) ligger undantaget kvar");
  });
});
