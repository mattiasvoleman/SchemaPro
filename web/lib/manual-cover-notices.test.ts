import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The manual (6.3, Besluten) says when the notices of a cover decision are written and what is said when they could not be: in the decision's own transaction for up to 30 lessons, after it in
 * pieces of 25 lessons, three tries each, and a warning with the number of lessons when a piece is not written (E5a, the review of the time limits, g1). The numbers are read from the gateway's
 * own file, so that a change of them is a change of the manual, and the warning is the catalog's.
 */
const ROOT = join(__dirname, "..", "..");
const MANUAL = readFileSync(join(ROOT, "docs", "manual", "anvandarmanual.html"), "utf8").replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const SERVICE = readFileSync(join(ROOT, "src", "cover", "cover.service.ts"), "utf8");
const number = (name: string): number => Number(new RegExp(`export const ${name} = (\\d+);`).exec(SERVICE)![1]);

describe("anvandarmanual 6.3: the notices of a decision", () => {
  it("says the numbers the gateway holds: 30 lessons in the decision's own transaction, pieces of 25, three tries", () => {
    expect(number("NOTICES_IN_THE_DECISION_MAX")).toBe(30);
    expect(number("NOTICE_PIECE_LESSONS")).toBe(25);
    expect(number("NOTICE_TRIES")).toBe(3);
    expect(MANUAL).toContain("Gäller beslutet högst 30 lektioner skrivs beskeden till klassen, vårdnadshavarna och lärarna i samma ögonblick som beslutet");
    // Not a promise: a transaction that has spent its time on the decision, and one whose notices cannot be written, leave them to the pieces (g579).
    expect(SERVICE).toContain("export const NOTICES_IN_THE_DECISION_BEFORE_MS = 20_000;");
    expect(MANUAL).toContain("Går det inte just då, för att beslutet tog lång tid eller för att något gick fel, skrivs de strax efter.");
    expect(MANUAL).toContain("skrivs beskeden strax efter, 25 lektioner i taget, och varje bit försöks tre gånger utan att någon får samma besked två gånger");
  });

  it("quotes the warning the page gives when a piece could not be written, as the catalog has it", () => {
    const warning = sv.coverBoard.unnotified.replace("{count, plural, one {en lektion eller ett rastvaktspass} other {# lektioner eller rastvaktspass}}", "N lektioner eller rastvaktspass");
    expect(MANUAL).toContain(warning.replace("Ändringen är gjord, men", "Ändringen är gjord, men"));
    expect(MANUAL).toContain("Då är det du som berättar det för dem.");
  });

  it("says that the tries end after a minute, which is the time the gateway gives them, and that a break duty can be among what was not told (g579)", () => {
    expect(SERVICE).toContain("export const NOTICES_BUDGET_MS = 60_000;");
    expect(MANUAL).toContain("Går en bit ändå inte att skriva, eller går det längre än en minut, står beslutet kvar");
    expect(SERVICE).toContain("piece.passNotices.map((notice) => notice.shiftId)");
    expect(MANUAL).toContain("säger för hur många lektioner eller rastvaktspass beskedet inte gick iväg");
  });

  it("is what the gateway does: the notices are told in the decision's transaction when they fit, and the answer carries `unnotified` when a piece is not written", () => {
    expect(SERVICE).toContain("async tellWithin(");
    expect(SERVICE).toContain("unnotified: string[]");
    expect(SERVICE).toContain("export const unsaid");
  });
});
