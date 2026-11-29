import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MASS_EDIT_MAX } from "@/lib/mass-edit";
import { createTranslator } from "use-intl";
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
    // A sentence with a plural in it is resolved by the same formatter the dialog uses, for the case the manual quotes.
    quoted(createTranslator({ locale: "sv", messages: sv, namespace: "massEdit" })("applyGoing", { count: 18 }));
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

  it("says when the answer stops holding (g553): a colleague's change of day or time shows on the page and drops it, anything else does not", () => {
    quoted("ändrar en kollega dag eller tid på en av lektionerna, gäller svaret inte längre");
    quoted("det som då krockar ställs undan om du valt det, och meddelandet efteråt säger hur många som ställdes undan");
    // What the sentence says is what the page does: the items carry what the page saw of the day and the clock only, so a change of a room or a teacher is not seen (lib/mass-edit.ts, shiftPlan).
    expect(readFileSync(join(ROOT, "web", "lib", "mass-edit.ts"), "utf8")).toContain("seenOf(lesson, patch)");
  });

  it("says how long Ångra stays and for whom the notice is, as the dialog and the gateway do (g553: the manual's other sentences were held by nothing)", () => {
    expect(readFileSync(join(ROOT, "web", "components", "schedule", "mass-edit-dialog.tsx"), "utf8")).toContain("const UNDO_TOAST_MS = 15_000;");
    quoted("Ångra i femton sekunder: det är samma ändring baklänges");
    // One notice for each person (tellOnce), and not one for each lesson.
    expect(SERVICE).toContain("tellOnce(");
    quoted("en gång per person");
    // The page's own undo list goes when lessons were moved (the selection bar says it to the history).
    expect(readFileSync(join(ROOT, "web", "components", "schedule", "selection-bar.tsx"), "utf8")).toContain("onApplied={() => history.clear()}");
    quoted("Hela schemats egen Ångra-lista nollställs när lektioner flyttats");
    // A clash is set aside on Parkering, and a card, a ring, a lesson somebody has changed and a lesson from a förläggning are not (the gateway's `parkable`).
    expect(SERVICE).toContain("entry.refusal.code === MASTER_LESSON_REFUSED && !entry.item.ring && !entry.item.card");
    quoted("ställs undan på Parkering");
    // The lock a move puts on (the gateway's `lockedByMove`), the notice to the pupils and the guardians, and the school's question in Direkt before the write (the dialog's `guard`).
    expect(SERVICE).toContain("lockedByMove");
    quoted("En flyttad lektion låses som vid en flytt för hand");
    quoted("ger besked till eleverna och vårdnadshavarna");
    expect(readFileSync(join(ROOT, "web", "components", "schedule", "mass-edit-dialog.tsx"), "utf8")).toContain("guard ? guard(send) : send()");
    quoted("har inte svarat på frågan om att familjerna får veta, ställs den innan något skrivs");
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
