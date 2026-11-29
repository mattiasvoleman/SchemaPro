import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Lägg det som går, Lägg ändå) says what ends an exemption. In Justera lektion a change of the day, the clock, Veckor (udda eller jämna) or the dates
 * (Från och med, Till och med) puts the answer yes back to what the lesson has (`edit` in components/schedule/lesson-edit-dialog.tsx, whose TIME_FIELDS hold the weeks), so that
 * the question is asked again of the new time and Spara sends `exempt: []`. The gateway on its own ends it on the day, the clock, the dates, the lock and the parking
 * (placementChanged, MasterLessons_exemption_ends) and not on a change of Veckor alone, which the page never lets through: an earlier text here said that Veckor leaves it, and was wrong.
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

describe("anvandarmanual 5.3, Lägg ändå: what ends the exemption", () => {
  it("names the weeks and the dates, which the dialog calls Veckor, Från och med and Till och med, and does not say that Veckor leaves it", () => {
    expect(sv.timetable.recurrenceLabel).toBe("Veckor");
    expect(sv.timetable.periodFrom).toBe("Från och med");
    expect(sv.timetable.periodTo).toBe("Till och med");
    expect(MANUAL).not.toContain("Ändrar du bara Veckor (udda eller jämna) ligger undantaget kvar");
    expect(MANUAL).toContain("får den andra veckor eller datum (Veckor, Från och med, Till och med), låses den upp eller parkeras den upphör undantaget");
  });
});
