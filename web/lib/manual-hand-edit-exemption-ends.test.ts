import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Lägg ändå) says what ends an exemption. In Justera lektion a change of the day, the clock, Veckor (udda eller jämna) or the dates
 * (Från och med, Till och med) puts the answer yes back to what the lesson itself has (`edit` in components/schedule/lesson-edit-dialog.tsx, TIME_FIELDS:
 * lesson-edit-dialog.exemption-weeks.test.tsx holds it), so the question is asked again of the new time and Spara sends `exempt: []`; the gateway on its own
 * ends it on the day, the clock, the dates, the lock and the parking (placementChanged, MasterLessons_exemption_ends) and says so (EXEMPTION_ENDED), and a
 * change of Veckor alone does not end it there, which the page never lets through: the manual must not say that Veckor leaves it.
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

describe("anvandarmanual 5.3, Lägg ändå: what ends an exemption", () => {
  it("does not say that a change of Veckor leaves it, and says that the dialog takes the answer back for Veckor as for the clock", () => {
    expect(sv.timetable.recurrenceLabel).toBe("Veckor");
    expect(MANUAL).not.toContain("Ändrar du bara Veckor (udda eller jämna) ligger undantaget kvar");
    expect(MANUAL).toContain("Ändrar du lektionens dag, klockslag, Veckor eller datum (Från och med, Till och med) i Justera lektion tar dialogen tillbaka ditt Lägg ändå");
  });

  it("says that a swap moves the lesson an exemption stands on when the reader picked it, and that Gör plats leaves it to the reader", () => {
    // swaps.apply.spec.ts "says what a swap took away" holds it in the gateway; the sentences are the page's.
    expect(sv.swaps.exemptionsEnded).toContain("och undantaget är borta");
    expect(sv.swaps.room.immovable.EXEMPT).toContain("flytta den för hand");
    expect(MANUAL).toContain("Väljer du själv lektionen i Föreslå byten eller Byt plats flyttas den ändå, och undantaget upphör");
  });

  it("points down to Lägga lunchen själv, which comes after Lägg ändå", () => {
    expect(MANUAL).toContain("(Lägga lunchen själv, nedan)");
    expect(MANUAL).not.toContain("(Lägga lunchen själv, ovan)");
  });
});
