import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Lägg det som går) says what the dialog says after the follow-ups of #536: the status line while Ångra works, what the message after Ångra
 * adds about the calendar, the subject the LOCK_NO_ROOM line names and where the rule is mended, and how many starts the judge is asked about. Each is held to the
 * dialog's own sentence (messages/sv.json) or to the constant in the gateway's source, so that the manual cannot say one thing and the page another.
 */
const ROOT = join(__dirname, "..", "..");
const MANUAL = readFileSync(join(ROOT, "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");
const PLAN = readFileSync(join(ROOT, "src", "board-fill", "fill-plan.ts"), "utf8");
const DIALOG = readFileSync(join(ROOT, "web", "components", "schedule", "fill-dialog.tsx"), "utf8");

describe("anvandarmanual 5.3, Lägg det som går: Ångra", () => {
  it("quotes the status line while Ångra works, both of its forms, as the dialog says them", () => {
    expect(MANUAL).toContain(sv.fillDialog.undoing);
    expect(MANUAL).toContain(sv.fillDialog.undoingPublished);
  });

  it("says that the line comes after half a second, as the dialog's constant has it", () => {
    expect(DIALOG).toContain("const STATUS_LINE_AFTER_MS = 500;");
    expect(MANUAL).toContain("Det kommer först efter en halv sekund");
  });

  it("says what the message adds about the calendar, in the order the dialog says it: moved, taken away, told", () => {
    expect(sv.fillDialog.undoneMoved).toContain("publicerade lektioner flyttades}} i kalendern");
    expect(sv.fillDialog.undoneCalendar).toContain("publicerade lektioner togs bort}} ur kalendern");
    const at = (needle: string): number => MANUAL.indexOf(needle);
    expect(at("flyttades i kalendern")).toBeGreaterThan(-1);
    expect(at("togs bort ur kalendern")).toBeGreaterThan(at("flyttades i kalendern"));
    expect(at("personer som fick besked")).toBeGreaterThan(at("togs bort ur kalendern"));
    expect(sv.fillDialog.undoneTold).toContain("fick besked");
    // The order is the dialog's: the description is built moved, taken, told.
    expect(DIALOG.indexOf('t("undoneMoved"')).toBeLessThan(DIALOG.indexOf('t("undoneCalendar"'));
    expect(DIALOG.indexOf('t("undoneCalendar"')).toBeLessThan(DIALOG.indexOf('t("undoneTold"'));
  });
});

describe("anvandarmanual 5.3, Lägg det som går: LOCK_NO_ROOM and the judge's starts", () => {
  it("quotes the dialog's own sentence for the lock reason, which names the subject and where the rule is mended", () => {
    const sentence = "Rätta regeln under Låsta salar (Tillgänglighet), så kan det läggas.";
    expect(sv.fillDialog.reasons.LOCK_NO_ROOM).toContain(sentence);
    expect(MANUAL).toContain(`skolans regel för Idrott pekar på inga salar som finns eller passar klassen. ${sentence}`);
  });

  it("says how many subjects the line names and what stands when the page does not know the name", () => {
    expect(DIALOG).toContain("const LOCK_SUBJECTS_SHOWN = 4;");
    expect(MANUAL).toContain("högst fyra får plats. Är det fler står det och 2 ämnen till efter dem");
    expect(sv.fillDialog.lockSubjectFallback).toBe("ämnet");
    expect(MANUAL).toContain("står ämnet");
  });

  it("says that the judge is asked about the six best starts first and 24 questions at most for a brick, as the planner's defaults are", () => {
    expect(PLAN).toContain("const judgeTries = options.judgeTries ?? 6;");
    expect(PLAN).toContain("options.judgeTriesMax ?? 24");
    expect(MANUAL).toContain("om brickans sex bästa tider");
    expect(MANUAL).toContain("högst 24 tider i allt, de sex första inräknade");
  });
});
