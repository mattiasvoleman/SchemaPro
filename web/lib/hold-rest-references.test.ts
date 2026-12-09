import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * HÅLL RESTEN: the places that send a school to the choice name it as the choice is named. The handbook (5.3), the sentences of the board's dialog (sv.json, en.json) and the gateway's own messages (the
 * question to the engine that holds too many bricks, or lessons that cannot be held) all say "generate with Håll resten", and for a long time there was no such choice on Generera (spår E:s rest, PR 1).
 * The choice is `generate.startHold`, under `generate.startTitle` (5.2); each reference says its label word for word, and the manual says it where the choice stands.
 */

const ROOT = join(__dirname, "..", "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const MANUAL = read("docs/manual/anvandarmanual.html");
const ASK_ENGINE = read("src/board-fill/ask-engine.service.ts");
const flat = (markup: string): string => markup.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");

/** Every string of a message catalogue with its path. */
function strings(node: unknown, path = ""): Array<[string, string]> {
  if (typeof node === "string") return [[path, node]];
  if (typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) => strings(value, path === "" ? key : `${path}.${key}`));
}

const generate = (catalogue: unknown): Record<string, string> => (catalogue as { generate: Record<string, string> }).generate;

describe("the choice Håll resten, and everything that sends a school to it", () => {
  it("is a choice under Utgå från ett schema on Generera, named as the references name it", () => {
    expect(generate(sv)["startHold"]).toBe("Håll resten");
    expect(generate(en)["startHold"]).toBe("Hold the rest");
    expect(generate(sv)["startTitle"]).toBe("Utgå från ett schema");
    // The page draws it (the option is in the card's list, behind the key above).
    expect(read("web/app/[locale]/(app)/admin/generate/start-from.tsx")).toMatch(/key: "HOLD_REST", label: t\("startHold"\)/);
  });

  it("is said by the board's dialog and the error sentences as the choice is named, in both languages", () => {
    for (const [catalogue, label, mention] of [
      [sv, "Håll resten", /h[åa]ll\w* resten/i],
      [en, "Hold the rest", /hold the rest/i],
    ] as const) {
      const found = strings(catalogue).filter(([path, text]) => mention.test(text) && !path.startsWith("generate.start"));
      // The question that holds too many bricks, and the lessons that cannot be held: both send the school here.
      expect(found.map(([path]) => path).sort()).toEqual(["fillDialog.askTooMany", "fillDialog.errors.askCannotHold"]);
      for (const [path, text] of found) expect(text, path).toContain(label);
    }
  });

  it("is said by the gateway's own refusals as the choice is named", () => {
    const mentions = [...ASK_ENGINE.matchAll(/h[åa]ll\w* resten/gi)].map((match) => match[0]);
    expect(mentions.length).toBeGreaterThanOrEqual(4);
    for (const mention of mentions) expect(mention).toBe("Håll resten");
  });

  it("is said by the manual as the choice is named, as a button of Generera, and where the choice stands: in 5.2, under Utgå från ett schema", () => {
    const text = flat(MANUAL);
    const mentions = [...text.matchAll(/h[åa]ll\w* resten/gi)].map((match) => match[0]);
    expect(mentions.length).toBeGreaterThanOrEqual(6);
    for (const mention of mentions) expect(mention).toBe("Håll resten");
    // 5.3's two references, written as the button they name and sent to 5.2.
    const s53 = MANUAL.slice(MANUAL.indexOf('<h3 id="s53"'), MANUAL.indexOf('<h3 id="s54"'));
    expect(flat(s53)).toContain("eller generera med Håll resten (5.2)");
    expect(s53).toContain('<span class="ui">Håll resten</span> (5.2)');
    expect(flat(s53)).toContain("Generera med Håll resten i stället, eller flytta en av dem");
    // 5.2 has the choice itself, as an item of the list under Utgå från ett schema.
    const s52 = MANUAL.slice(MANUAL.indexOf('<h3 id="s52"'), MANUAL.indexOf('<h3 id="s53"'));
    const under = s52.slice(s52.indexOf('<span class="ui">Utgå från ett schema</span>'));
    expect(under).toContain('<li><span class="ui">Håll resten</span>: det enda valet som <em>låser</em>');
    // And chapter 9's row for a solver that did not finish sends the school to the board, to Håll resten and to Utgå från ett schema.
    const row = MANUAL.slice(MANUAL.indexOf("Gör det kortets"));
    const cell = flat(row.slice(0, row.indexOf("</tr>")));
    expect(cell).toContain("Öppna brädet");
    expect(cell).toContain("Håll resten (5.2)");
    expect(cell).toContain("Utgå från ett schema (5.2)");
  });
});
