import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * 4.2 (Lägg förläggningarna i veckan) on Skriv in förläggningarna (E4b, spår E:s rest PR 2): the manual names the button as the page does, where it stands, and says what the dialog says it does: the
 * four reasons a förläggning is left, the restore point, and the question of Direkt. A sentence of the dialog that changes its meaning falls here until the manual has it too.
 */

const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8");
const flat = (markup: string): string => markup.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
const writeIn = (sv as unknown as { writeIn: Record<string, unknown> }).writeIn as Record<string, string> & { left: Record<string, string>; roomNotAllowed: Record<string, string> };

const section = (): string => {
  const start = MANUAL.indexOf('<h4 id="forlagg-i-veckan"');
  return flat(MANUAL.slice(start, MANUAL.indexOf('<h4 id="forlagg-par-och-veckor"', start)));
};
const bullet = (): string => {
  const text = section();
  const from = text.indexOf(`${writeIn["openButton"]}.`);
  return from < 0 ? "" : text.slice(from, text.indexOf("Varningar.", from));
};

describe("4.2 on the button Skriv in förläggningarna", () => {
  it("names the button as the page does, beside Kontrollera veckan, in the section about laying the förläggningar in the week", () => {
    expect(writeIn["openButton"]).toBe("Skriv in förläggningarna");
    expect(bullet(), "the section has no item for the button").not.toBe("");
    expect(bullet()).toContain("bredvid Kontrollera veckan");
  });

  it("says what the dialog says it does: preview that writes nothing, what is written and replaced, the calendar in Direkt, the restore point and that the lessons are locked and written again by Generera", () => {
    const text = bullet();
    for (const phrase of [
      "räknar först vad en skrivning skulle göra och skriver ingenting",
      "hur många lektioner som skrivs in och för hur många poster",
      "en tidigare körning skrev ur förläggningar som ersätts",
      "daterade lektioner som tas bort ur kalendern från idag",
      "Efteråt står hur många daterade lektioner som försvann ur kalendern",
      "de nya kommer dit vid nästa publicering (5.6)",
      "om skolan har en publicerad period och inte har svarat än",
      "den körningen sparar då inget",
      "Lektionerna blir låsta, och Generera skriver om dem ur raderna nästa gång",
      "tas en version av schemat som det är nu (5.5)",
      "Skriver något annat om schemat just nu får du veta det, och ingenting ändras",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says each reason a förläggning is left, as the dialog says it: the week's verdict, the room the generator would not take (four ways), no room, and a block", () => {
    const text = bullet();
    expect(text).toContain("veckan håller inte raden");
    expect(text).toContain("generatorn tar inte salen");
    // The four ways, in the order of the dialog's own sentences.
    for (const [key, phrase] of [
      ["SEATS", "för få platser"],
      ["TYPE", "en annan sorts sal än ämnet kräver"],
      ["YEARS", "avstängd för klassens årskurser"],
      ["LOCK", "skolans regel för ämnet nämner andra salar"],
    ] as const) {
      expect(writeIn.roomNotAllowed[key], key).toBeTruthy();
      expect(text, key).toContain(phrase);
    }
    expect(writeIn.left["NO_ROOM"]).toMatch(/Bara motorn väljer sal/);
    expect(text).toContain("raden anger ingen sal (bara motorn väljer sal");
    expect(writeIn.left["BLOCK"]).toMatch(/parallellt blocks förläggning är motorns/);
    expect(text).toContain("raden hör till ett parallellt block (blockets lektioner läggs av Generera)");
  });
});
