import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MASS_EDIT_CAPS, MASS_EDIT_MAX_LOCK_UNITS } from "@/lib/mass-edit";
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
const DTO = readFileSync(join(ROOT, "src", "calendar", "dto", "mass-edit.dto.ts"), "utf8");
const SV_TIMETABLE_LOCK = sv.timetable.bulkLockTooMany;

const quoted = (sentence: string) => expect(MANUAL).toContain(sentence);

describe("anvandarmanual 5.3: Flytta flera lektioner på en gång", () => {
  it("names the button, the two fields and the buttons of the dialog as the dialog does", () => {
    const { massEdit } = sv;
    for (const word of [massEdit.days, massEdit.minutes, massEdit.check, massEdit.cancel, massEdit.undo]) quoted(word);
    // The buttons that write say the kind in the catalogue (an ICU select) and a plural in it: the manual quotes them for Flytta as the dialog writes them.
    const say = createTranslator({ locale: "sv", messages: sv, namespace: "massEdit" });
    quoted(say("applyAll", { kind: "shift", count: 20 }));
    quoted(say("applyGoing", { kind: "shift", count: 18 }));
  });

  it("says the answer as the dialog does, and the one reason it does not ask", () => {
    expect(sv.massEdit.answer.startsWith("{going} går, ")).toBe(true);
    quoted("18 går, 2 krockar");
    expect(sv.massEdit.outside).toContain("hamna utanför veckan eller dygnet");
    quoted("1 lektion skulle hamna utanför veckan eller dygnet");
  });

  it("says how many lessons it takes, as many as the page lets a selection hold, and what the bar's button says when there are more", () => {
    const say = createTranslator({ locale: "sv", messages: sv, namespace: "timetable" });
    const caps = MASS_EDIT_CAPS;
    quoted(`högst ${caps.shift} lektioner åt gången vid en flytt`);
    quoted(`högst ${caps.room} vid ett byte av sal`);
    quoted(`högst ${caps.teacher} vid ett byte av lärare`);
    quoted(`högst ${caps.park} vid en parkering`);
    quoted("Rutan säger det tak som gäller för det du valt");
    expect(readFileSync(join(ROOT, "web", "components", "schedule", "mass-edit-dialog.tsx"), "utf8")).toContain('t("cap", { kind, max: MASS_EDIT_CAPS[kind] })');
    // What the bar says when there are more, in the page's words.
    quoted(say("bulkTooMany", { kinds: "Flytta och Parkera", count: 2, max: caps.shift }).replace(" Rensa några först.", ""));
  });

  it("names the other buttons of the bar and the words of the dialog for them, as the page says them", () => {
    const { timetable, massEdit } = sv;
    for (const word of [timetable.bulkRoom, timetable.bulkTeacher, timetable.bulkPark, timetable.bulkLock, timetable.bulkUnlock, massEdit.roomNone, massEdit.unlockMoved, massEdit.undoAgain]) quoted(word);
    const say = createTranslator({ locale: "sv", messages: sv, namespace: "massEdit" });
    // The choices of Flytta when some clash (leave them, or set them aside), and the only one of Byt sal and Byt lärare.
    quoted(say("applyPark", { count: 18 }));
    quoted(say("applyGoing", { kind: "room", count: 18 }));
    quoted(say("applyGoing", { kind: "teacher", count: 18 }));
    quoted(say("keepLine", { count: 2 }));
  });

  it("quotes the sentences the dialog says of what stands as asked already, of what a clash does and of what a write did, as the catalogue says them", () => {
    const say = createTranslator({ locale: "sv", messages: sv, namespace: "massEdit" });
    quoted(say("same", { kind: "room", count: 2 }));
    quoted(say("same", { kind: "lock", count: 1 }));
    quoted(say("same", { kind: "park", count: 1 }));
    quoted(say("done", { kind: "park", count: 12 }));
    quoted(say("done", { kind: "lock", count: 12 }));
    quoted(say("done", { kind: "room", count: 12 }));
    quoted(say("lockedByMove", { count: 1 }));
    quoted(say("blockLeft", { count: 4, blocks: "Språkval" }).split(".")[0]! + ".");
    quoted(say("exemptionEnds", { count: 2 }).split(".")[0]! + ".");
  });

  it("says what the gateway keeps to for the undo of a parking and for a lock a colleague has set, as the service does", () => {
    // The undo of a parking says where the lesson stood, its room and its lock, and waits for the lock the lesson holds (mass-edit.service.ts, PUT_BACK).
    expect(SERVICE).toContain("const PUT_BACK = ['dayOfWeek', 'startTime', 'endTime', 'roomId', 'isLocked']");
    expect(SERVICE).toContain("expected: { isParked: true, isLocked: held.isLocked as boolean");
    quoted("Ångra av Parkera lägger varje lektion tillbaka där den stod, i sin sal och med det lås den hade");
    // A lesson of a parallel block that is set aside says the block splits, before the write (the question says it), and the dialog says it in its own words.
    expect(SERVICE).toContain("leavingBlock");
    quoted("ställs undan en och en och blocken står kvar utan dem");
  });

  it("says what it keeps to when the answer stops holding: the page drops it for a change of day or time, and the gateway for the rest (MASS_EDIT_ANSWER_CHANGED)", () => {
    quoted("ändrar en kollega dag eller tid på en av lektionerna, gäller svaret inte längre");
    quoted("kommer en lektion som svaret sa gick att krocka skrivs ingenting");
    expect(SERVICE).toContain("MASS_EDIT_ANSWER_CHANGED");
    expect(SERVICE).toContain("surprising");
    quoted("fler gick än frågan sa");
    // What the sentence says is what the page does: the items carry what the page saw of the day and the clock only, and the write names the lessons the question refused.
    expect(readFileSync(join(ROOT, "web", "lib", "mass-edit.ts"), "utf8")).toContain("seenOf(lesson, patch)");
    expect(readFileSync(join(ROOT, "web", "components", "schedule", "mass-edit-dialog.tsx"), "utf8")).toContain("expectedClashing: refusedOf(current)");
  });

  it("says the three choices of what clashes as the dialog gives them, and that a room or a teacher that is busy leaves the lesson where it is", () => {
    quoted("låter dem stå kvar som de är");
    quoted("ställer undan de som krockar");
    quoted("den ställs inte undan för det");
    expect(SERVICE).toContain("`KEEP` writes what goes and leaves the rest as it is");
    // Byt sal and Byt lärare send KEEP and no other choice: the dialog's button for setting aside is Flytta's.
    expect(readFileSync(join(ROOT, "web", "components", "schedule", "mass-edit-dialog.tsx"), "utf8")).toContain('kind === "shift" && parkable > 0');
  });

  it("says how many units a lock takes, as the gateway counts them, and what an unlock takes with it", () => {
    quoted("Högst 70 enheter går i en och samma ändring");
    quoted("en lektion med undantag med flit två när låset tas av");
    quoted("Lås upp tar bort ett undantag med flit med låset");
    expect(MASS_EDIT_MAX_LOCK_UNITS).toBe(70);
    expect(DTO).toContain("export const MASS_EDIT_MAX_LOCK_UNITS = 70;");
    expect(SV_TIMETABLE_LOCK).toContain("enheter");
  });

  it("says how long Ångra stays and for whom the notice is, as the dialog and the gateway do (g553: the manual's other sentences were held by nothing)", () => {
    const dialog = readFileSync(join(ROOT, "web", "components", "schedule", "mass-edit-dialog.tsx"), "utf8");
    expect(dialog).toContain("const UNDO_TOAST_MS = 15_000;");
    quoted("Ångra i femton sekunder: det är samma ändring baklänges");
    // One notice for each person (tellOnce), and not one for each lesson.
    expect(SERVICE).toContain("tellOnce(");
    quoted("en gång per person");
    // The page's own undo list goes when lessons were moved, and when nothing else is (the selection bar says it to the history).
    expect(readFileSync(join(ROOT, "web", "components", "schedule", "selection-bar.tsx"), "utf8")).toContain('onApplied={massKind === "shift" ? () => history.clear() : noop}');
    quoted("Hela schemats egen Ångra-lista nollställs när lektioner flyttats");
    quoted("Schemats egen Ångra-lista nollställs bara av Flytta");
    // A clash is set aside on Parkering, and a card, a ring, a lesson somebody has changed and a lesson from a förläggning are not (the gateway's `parkable`).
    expect(SERVICE).toContain("entry.refusal.code === MASTER_LESSON_REFUSED && !entry.item.ring && !entry.item.card");
    quoted("på Parkering (5.3)");
    // The lock a move puts on (the gateway's `lockedByMove`), the notice to the pupils and the guardians, and the school's question in Direkt before the write and before the undo (the dialog's `guard`).
    expect(SERVICE).toContain("lockedByMove");
    quoted("En flyttad lektion låses som vid en flytt för hand");
    quoted("ger besked till eleverna och vårdnadshavarna");
    expect(dialog).toContain("guard ? guard(send) : send()");
    expect(dialog).toContain("guard ? guard(send) : send()".repeat(1));
    expect(dialog.match(/guard \? guard\(send\) : send\(\)/g)).toHaveLength(2);
    quoted("har inte svarat på frågan om att familjerna får veta, ställs den innan något skrivs");
    quoted("ställs frågan igen innan Ångra skrivs");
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
