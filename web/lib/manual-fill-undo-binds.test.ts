import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * What manual-fill-undo.test.ts leaves loose (g540b, on 442413fcc). It is held to the dialog's own words and to the constants in the source; the sentences of the
 * manual that say WHEN something is shown, and what a number counts, were held to nothing, and one of its checks was satisfied by another section:
 *
 *  - "fick besked" stands in 5.5 as well, after 5.3 in the file, so a manual from which 5.3's clause was deleted passed the order check on 5.5's words. The order is read
 *    in the paragraph about Ångra only.
 *  - The line the manual quotes for LOCK_NO_ROOM was held at its tail ("Rätta regeln under Låsta salar ..."); the rest of it, and "och N ämnen till", was the manual's own.
 *    It is now the dialog's sentence formatted, as the page formats it.
 *  - The long form of the status line is for Direkt with a publication that holds, the line is not up while the school is asked, and a part of the calendar message
 *    that is none is not said: each sentence of the manual is held to the line of the dialog that does it.
 *  - 24 is the most questions for one brick in the two rounds together (`judgeTries + questions < judgeTriesMax`), and nothing in the gateway gives the planner other
 *    numbers than its defaults.
 */
const ROOT = join(__dirname, "..", "..");
const MANUAL = readFileSync(join(ROOT, "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");
const PLAN = readFileSync(join(ROOT, "src", "board-fill", "fill-plan.ts"), "utf8");
const SERVICE = readFileSync(join(ROOT, "src", "board-fill", "board-fill.service.ts"), "utf8");
const DIALOG = readFileSync(join(ROOT, "web", "components", "schedule", "fill-dialog.tsx"), "utf8");
const dialog = createTranslator({ locale: "sv", messages: sv, namespace: "fillDialog" }) as unknown as (key: string, values?: Record<string, string | number>) => string;

/** The paragraph about Ångra's status line and calendar message, which is where the sentences below are said. */
const FROM = "Medan Ångra arbetar";
const TO = "står inget om kalendern.";
const ANGRA = MANUAL.slice(MANUAL.indexOf(FROM), MANUAL.indexOf(TO) + TO.length);

describe("anvandarmanual 5.3, Ångra: the paragraph is the one that is read", () => {
  it("is found, and is the paragraph and not the manual", () => {
    expect(MANUAL.indexOf(FROM)).toBeGreaterThan(-1);
    expect(MANUAL.indexOf(TO)).toBeGreaterThan(MANUAL.indexOf(FROM));
    expect(ANGRA.length).toBeLessThan(2500);
  });

  it("says the three parts of the calendar message in the dialog's order, each of them in this paragraph (5.5 has the same words)", () => {
    const at = (needle: string): number => ANGRA.indexOf(needle);
    expect(at("flyttades i kalendern")).toBeGreaterThan(-1);
    expect(at("togs bort ur kalendern")).toBeGreaterThan(at("flyttades i kalendern"));
    expect(at("personer som fick besked")).toBeGreaterThan(at("togs bort ur kalendern"));
  });

  it("says that a part that is none is left out and that a restore that touched none says nothing of the calendar, as the dialog does", () => {
    expect(DIALOG).toContain('moved > 0 ? t("undoneMoved", { count: moved }) : ""');
    expect(DIALOG).toContain('taken > 0 ? t("undoneCalendar", { count: taken }) : ""');
    expect(DIALOG).toContain('told > 0 ? t("undoneTold", { count: told }) : ""');
    expect(DIALOG).toContain('description === "" ? undefined : { description }');
    expect(ANGRA).toContain("Har Ångra rört publicerade lektioner säger meddelandet");
    expect(ANGRA).toContain("Rörde Ångra inga publicerade lektioner står inget om kalendern.");
  });
});

describe("anvandarmanual 5.3, Ångra: when the status line is up", () => {
  it("is the long form for Direkt with a publication, as the dialog chooses it", () => {
    expect(DIALOG).toContain('reach?.mode === "DIRECT" && reach.period !== null && reach.academicYearId === yearId ? "undoingPublished" : "undoing"');
    expect(ANGRA).toMatch(/I en skola som publicerar i Direkt \(5\.7\) och har en publicerad period[^.]*? står i stället Ångrar påfyllningen\. Det kan ta en halv minut/);
  });

  it("comes after the constant's half second, which the timer reads, and not at once for a restore that answers at once", () => {
    expect(DIALOG).toContain("}, STATUS_LINE_AFTER_MS);");
    expect(ANGRA).toContain("så en Ångra som går på ett ögonblick visar det inte.");
  });

  it("is set up inside what the school's question runs, so that it is not up while the school is asked, and the manual says so", () => {
    const from = DIALOG.indexOf("const restore = (confirmHandChanged");
    const end = "return guard ? guard(run) : run();";
    const body = DIALOG.slice(from, DIALOG.indexOf(end, from) + end.length);
    expect(from).toBeGreaterThan(-1);
    expect(body).toContain(end);
    expect(body.indexOf("setTimeout(")).toBeGreaterThan(body.indexOf("const run = async"));
    expect(ANGRA).toContain("Ställer Ångra en fråga (nedan) visas meddelandet inte medan frågan väntar på dig.");
  });
});

describe("anvandarmanual 5.3, the row for LOCK_NO_ROOM: the dialog's sentence, as the page formats it", () => {
  it("is quoted whole, with N for the count and the subject the page names", () => {
    const line = dialog("reasons.LOCK_NO_ROOM", { count: 3, subjects: "Idrott", more: 0 });
    expect(line.startsWith("3 lades inte: skolans regel för Idrott pekar på")).toBe(true);
    expect(MANUAL).toContain(`N${line.slice(1)}`);
  });

  it("says 'och N ämnen till' for the subjects that did not fit on the line, in the singular for one, and the manual shows the plural", () => {
    expect(dialog("reasons.LOCK_NO_ROOM", { count: 6, subjects: "Bild, Idrott, Musik, Slöjd", more: 2 })).toContain("Bild, Idrott, Musik, Slöjd och 2 ämnen till pekar på");
    expect(dialog("reasons.LOCK_NO_ROOM", { count: 5, subjects: "Bild, Idrott, Musik, Slöjd", more: 1 })).toContain("Slöjd och 1 ämne till pekar på");
    expect(MANUAL).toContain("och 2 ämnen till");
  });

  it("names at most four subjects, in Swedish order, and falls back on the word the manual gives", () => {
    expect(DIALOG).toContain(".slice(0, LOCK_SUBJECTS_SHOWN)");
    expect(DIALOG).toContain("more: Math.max(0, lockedSubjects.length - LOCK_SUBJECTS_SHOWN)");
    expect(DIALOG).toMatch(/const lockedSubjects =[^;]*\.sort\(\(a, b\) => a\.localeCompare\(b, "sv"\)\)/);
    expect(DIALOG).toContain('t("lockSubjectFallback")');
  });
});

describe("anvandarmanual 5.3, the judge's questions: what 24 counts", () => {
  it("is the most for one brick in both rounds together, and the planner's defaults are the gateway's", () => {
    expect(PLAN).toContain("const judgeTriesMax = Math.max(judgeTries, options.judgeTriesMax ?? 24);");
    expect(PLAN).toContain("judgeTries + questions < judgeTriesMax");
    // The gateway gives the planner no numbers of its own: what the manual says of six and 24 is what the defaults are.
    expect(SERVICE).not.toMatch(/judgeTries/);
  });
});
