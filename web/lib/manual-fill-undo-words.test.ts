import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Five sentences of the manual's 5.3 (Lägg det som går: Ångra, and the rows of the table for the judge and the lock) that said less than the code does, or a word that
 * a reader of the manual cannot be expected to know (g540b, on 442413fcc). Each is held to the line of the source it describes.
 *
 *  - "i svensk ordning" is `localeCompare(b, "sv")`: the alphabet with å, ä and ö last. "och därefter och 2 ämnen till" had two "och" and left the 2 unsaid: it is how many subjects
 *    did not fit on the line.
 *  - "sex bästa tider" is six only for a brick that has six; with fewer the judge is asked about all (`Math.min(ordered.length, judgeTries)`). "högst 24 frågor för en bricka" did not say that
 *    the 24 is the two rounds together, the first six counted (`judgeTries + questions < judgeTriesMax`), and "frågor" is also what the school's question in Direkt is called in the same section.
 *  - "tid över" is the proposal's time, not a free time of the week, which the word is everywhere else in the manual.
 *  - A publication "som ännu gäller" is what 5.7 says and what the gateway counts (the latest valid publication, validTo today or later); "har en publicerad period" also fits one that is over.
 *  - "en gång var" could be read as "each of the three numbers once". It means each person once (`tellFamilies` counts distinct people), and that a part that is none is not said.
 */
const ROOT = join(__dirname, "..", "..");
const RAW = readFileSync(join(ROOT, "docs", "manual", "anvandarmanual.html"), "utf8");
const MANUAL = RAW.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const PLAN = readFileSync(join(ROOT, "src", "board-fill", "fill-plan.ts"), "utf8");
const DIALOG = readFileSync(join(ROOT, "web", "components", "schedule", "fill-dialog.tsx"), "utf8");
const RESTORE = readFileSync(join(ROOT, "src", "calendar", "restore-calendar.ts"), "utf8");

describe("anvandarmanual 5.3, Lägg det som går: the words of the lock row and the judge row", () => {
  it("says how the subjects are ordered as the page orders them, and what the number after 'och' counts", () => {
    expect(DIALOG).toContain('localeCompare(b, "sv")');
    expect(MANUAL).not.toContain("i svensk ordning");
    expect(MANUAL).toContain("Ämnena står i bokstavsordning, med å, ä och ö sist, och högst fyra får plats.");
    expect(MANUAL).toContain("talet är hur många som inte fick plats");
  });

  it("says that the judge is asked about six starts, or all a brick has, and that 24 is the most in both rounds together", () => {
    expect(PLAN).toContain("Math.min(ordered.length, judgeTries)");
    expect(PLAN).toContain("judgeTries + questions < judgeTriesMax");
    expect(MANUAL).toContain("om brickans sex bästa tider (alla, om brickan hade färre)");
    expect(MANUAL).toContain("så att en bricka prövas på högst 24 tider i allt, de sex första inräknade. Det betyder inte att ingen tid finns");
    expect(MANUAL).not.toContain("högst 24 frågor för en bricka");
  });

  it("says that it is the proposal's time that is left, and for which bricks the judge is asked again, in the order they were tried", () => {
    expect(PLAN).toContain("if (ordered.length > judgeTries) refused.push(");
    expect(MANUAL).not.toContain("Har förslaget tid över");
    expect(MANUAL).toContain("Har förslagets tid inte tagit slut när varje bricka har prövats frågar det om fler tider för de brickor kontrollen nekade, i den ordning de prövades");
  });
});

describe("anvandarmanual 5.3, Lägg det som går: Ångra", () => {
  it("says of the publication that it holds, as 5.7 does, for the long form of the status line", () => {
    expect(MANUAL).toContain("har en publicerad period som ännu gäller, och en ändring i Schema");
    expect(MANUAL).toMatch(/I en skola som publicerar i Direkt \(5\.7\) och har en publicerad period som ännu gäller för det läsår du har öppet står i stället Ångrar påfyllningen\./);
  });

  it("says that each person is counted once and that a part that is none is left out, and does not say 'en gång var'", () => {
    expect(RESTORE).toContain("return told.size;");
    expect(DIALOG).toContain('moved > 0 ? t("undoneMoved", { count: moved }) : ""');
    expect(MANUAL).not.toContain("en gång var");
    expect(MANUAL).toContain("Det som är noll nämns inte, och varje person räknas en gång, som när du återställer en version (5.5).");
  });

  it("keeps what Ångra does once and what it says while it works in two paragraphs", () => {
    expect(RAW).toMatch(/under <span class="ui">Versioner<\/span> \(5\.5\)\.\s*<\/p>\s*<p>\s*Medan Ångra arbetar visar sidan/);
  });
});
