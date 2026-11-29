import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MASS_EDIT_MAX } from "@/lib/mass-edit";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Flytta flera lektioner på en gång) quotes the dialog of Flytta and the sentences the page and the gateway say, in their own words. They are read off
 * web/messages/sv.json and the gateway's files here, so that the page, the gateway and the text cannot part without a test noticing. A sentence with a plural in it is resolved
 * by hand for the case the manual quotes.
 */
const ROOT = join(__dirname, "..", "..");
const MANUAL = readFileSync(join(ROOT, "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");
const SERVICE = readFileSync(join(ROOT, "src", "calendar", "mass-edit.service.ts"), "utf8");
const LOCK = readFileSync(join(ROOT, "src", "optimization", "regeneration-lock.ts"), "utf8");

const quoted = (sentence: string) => expect(MANUAL).toContain(sentence);

describe("anvandarmanual 5.3: Flytta flera lektioner på en gång", () => {
  it("names the button, the two fields and the buttons of the dialog as the dialog does", () => {
    const { massEdit } = sv;
    for (const word of [massEdit.days, massEdit.minutes, massEdit.check, massEdit.cancel, massEdit.undo]) quoted(word);
    quoted(massEdit.applyAll.replace("{count}", "20"));
    quoted(massEdit.applyGoing.replace("{count}", "18"));
  });

  it("says the answer as the dialog does, and the one reason it does not ask", () => {
    expect(sv.massEdit.answer.startsWith("{going} går, ")).toBe(true);
    quoted("18 går, 2 krockar");
    expect(sv.massEdit.outside).toContain("hamna utanför veckan eller dygnet");
    quoted("1 lektion skulle hamna utanför veckan eller dygnet");
  });

  it("says how many lessons it takes, as many as the page lets a selection hold, and what the bar's button says when there are more", () => {
    quoted(`högst ${MASS_EDIT_MAX} åt gången`);
    quoted(`högst ${MASS_EDIT_MAX} kan flyttas åt gången`);
    expect(sv.timetable.bulkShiftTooMany).toContain("kan flyttas åt gången");
  });

  it("says the version, the lock and the time the gateway keeps to", () => {
    expect(SERVICE).toContain("'Före mängdändring'");
    quoted("Före mängdändring");
    expect(LOCK).toContain("Grundschemat skrivs om just nu");
    quoted("Grundschemat skrivs om just nu");
    // Fifteen seconds: what Generera waits (five) and ten more.
    expect(SERVICE).toContain("GENERERA_WAITS_FOR_THE_YEAR_MS = 5_000");
    expect(SERVICE).toContain("MASS_EDIT_MAX_HOLD_MS = GENERERA_WAITS_FOR_THE_YEAR_MS + 10_000");
    quoted("högst femton sekunder");
    quoted("väntar högst fem sekunder");
  });
});
