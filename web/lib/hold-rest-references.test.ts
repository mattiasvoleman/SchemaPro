import { readFileSync } from "node:fs";
import { join } from "node:path";
import { IntlMessageFormat } from "intl-messageformat";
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

  it("is said by the board's dialog and the error sentences as the choice is named, in both languages, and every mention of it is spelled the same (not one among several)", () => {
    for (const [catalogue, label, mention] of [
      [sv, "Håll resten", /h[åa]ll\w* (kvar )?resten/gi],
      [en, "Hold the rest", /(hold|keep)\w* the rest/gi],
    ] as const) {
      const found = strings(catalogue).filter(([path, text]) => text.match(mention) !== null && !path.startsWith("generate.start"));
      // The question that holds too many bricks, and the lessons that cannot be held: both send the school to a choice of Generera. And the question before a run of Håll resten in Direkt,
      // which says what that run does.
      // The week check's notice about posts that change teacher ahead says which lessons keep their teachers, and names the choice that holds them.
      expect(found.map(([path]) => path).sort()).toEqual(["directReach.holdRest", "fillDialog.askTooMany", "fillDialog.errors.askCannotHold", "weekCheck.handover.body"]);
      // Every mention in a string is the label, word for word: a string that has five and spells one of them another way is the one a school reads.
      for (const [path, text] of found) for (const said of text.match(mention) ?? []) expect(said, path).toBe(label);
    }
  });

  // WHICH CHOICE EACH REFUSAL SENDS THE SCHOOL TO (the review of #669, M2). Håll resten holds the lessons that stand as locks, exactly as the question to the engine does, so a refusal that comes of
  // holding them (a lunch they take, a week that is refused when they are held, a förläggning that cannot stand beside them, a block) is the same refusal there: the school is sent to the choice
  // that lets the engine move them (Årets grundschema som det är). What Håll resten is the answer to is a question too large to ask, and lessons that cannot be held still one by one.
  const SOMETHING_TO_MOVE = { sv: "Årets grundschema som det är", en: "This year's grundschema as it is" };
  const HOLD = { sv: "Håll resten", en: "Hold the rest" };

  it("sends the school to the choice that settles it, for each reason the question to the engine cannot hold the lessons: the lunch, the refused week, the förläggning and the block to the choice that moves them, the lessons that do not settle to Håll resten", () => {
    const say = (catalogue: unknown, locale: "sv" | "en", values: Record<string, unknown>): string => {
      const text = (catalogue as { fillDialog: { errors: { askCannotHold: string } } }).fillDialog.errors.askCannotHold;
      return new IntlMessageFormat(text, locale).format({ lessons: 3, className: "7A", day: "måndag", named: "Matematik 7A", refusal: "BLOCK_PARTLY_LOCKED_SUMMARY", ...values }) as string;
    };
    for (const [catalogue, locale] of [[sv, "sv"], [en, "en"]] as const) {
      const moves = SOMETHING_TO_MOVE[locale];
      const holds = HOLD[locale];
      for (const [what, values] of [
        ["a lunch the locks take", { reason: "LUNCH" }],
        ["a week refused when the lessons are held", { reason: "REFUSED", refusal: "STAFF_UNSTAFFED_REQUIREMENTS" }],
        ["a block that is refused when the lessons are held", { reason: "REFUSED", refusal: "BLOCK_PARTLY_LOCKED_SUMMARY" }],
        ["a förläggning that cannot stand beside them", { reason: "REFUSED", refusal: "PLACEMENTS_REFUSED_SUMMARY" }],
      ] as const) {
        const said = say(catalogue, locale, values);
        expect(said, `${locale}: ${what}`).toContain(moves);
        expect(said, `${locale}: ${what}`).not.toContain(holds);
      }
      // Lessons that cannot be held still one by one: Håll resten holds them as fixed lessons of the week and lets go of the ones that no longer answer their post.
      const settle = say(catalogue, locale, { reason: "DOES_NOT_SETTLE" });
      expect(settle, locale).toContain(holds);
      expect(settle, locale).not.toContain(moves);
      // Bricks the proposal laid have no place left: neither choice is the answer, and the sentence names none.
      const proposal = say(catalogue, locale, { reason: "PROPOSAL" });
      expect(proposal, locale).not.toContain(holds);
      expect(proposal, locale).not.toContain(moves);
    }
    // And the question that has too many bricks to ask: ask about fewer, or generate with Håll resten.
    expect(strings(sv).find(([path]) => path === "fillDialog.askTooMany")![1]).toContain(HOLD.sv);
    expect(strings(en).find(([path]) => path === "fillDialog.askTooMany")![1]).toContain(HOLD.en);
  });

  it("is said by the gateway's own refusals as the choice is named, and each refusal names the choice that settles it", () => {
    const mentions = [...ASK_ENGINE.matchAll(/h[åa]ll\w* (kvar )?resten/gi)].map((match) => match[0]);
    expect(mentions.length).toBeGreaterThanOrEqual(3);
    for (const mention of mentions) expect(mention).toBe("Håll resten");
    // Which reason each mention of a choice belongs to: the next `reason: '…'` after the sentence is its problem's own. Read as a list of (choice, reason) pairs, in the order the file has them.
    const pairs = [...ASK_ENGINE.matchAll(/Generera med (Håll resten|Årets grundschema som det är)[\s\S]{0,260}?reason: '([A-Z_]+)'/g)].map((match) => [match[2], match[1]] as const);
    expect(Object.fromEntries(pairs)).toEqual({
      REFUSED: "Årets grundschema som det är",
      DOES_NOT_SETTLE: "Håll resten",
      LUNCH: "Årets grundschema som det är",
    });
    expect(ASK_ENGINE).toContain("Fråga om en klass eller en årskurs i taget, eller generera med Håll resten");
  });

  it("is told by the manual as it works: a lesson is held only while it answers its post, a block is held whole or not at all, and what is let go is said on the run's line (the review of #669, M1 and M3)", () => {
    const s52 = flat(MANUAL.slice(MANUAL.indexOf('<h3 id="s52"'), MANUAL.indexOf('<h3 id="s53"')));
    const hold = s52.slice(s52.indexOf("Håll resten: det enda valet som låser"));
    // Each reason a lesson is let go, as the gateway has them (held-lessons.ts): the teacher, the weeks, fewer lessons, no post, and a block that is not whole.
    for (const phrase of ["en annan lärare", "en annan lektionslängd", "andra veckor", "en annan period", "dragit längre eller kortare", "färre lektioner", "är posten borttagen", "släpps lektionen", "ett parallellt block där något saknas eller har ändrats", "motorn lägger hela blocket"]) {
      expect(hold, phrase).toContain(phrase);
    }
    // What the line of the run says of it, in the catalogue's own words.
    expect(s52).toContain("säger raden i stället hur många av de lagda lektionerna som släpptes och varför");
    expect(generate(sv)["startNoteHoldReleased"]).toContain("släpptes");
    for (const reason of ["NO_POST", "OTHER_WEEKS", "OTHER_LENGTH", "MORE_THAN_ASKED", "TEACHER_CHANGED", "BLOCK_OPEN"]) {
      expect((generate(sv) as unknown as { startDrop: Record<string, string> }).startDrop[reason], reason).toBeTruthy();
    }
    // The choice's own text on the page says the rule in a sentence, in both languages.
    expect(generate(sv)["startHoldBody"]).toContain("släpps lektionen");
    expect(generate(en)["startHoldBody"]).toContain("the lesson is let go");
    // And no sentence claims more of the choice than it does: a hand-laid lesson stays whichever choice is made.
    expect(s52).toContain("låsta och handlagda lektioner är kvar vilket val du än gör");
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
    // The lunch a lock takes is not settled by holding more of the week: it is sent to the choice that moves the lessons.
    expect(flat(s53)).toContain("Generera med Årets grundschema som det är i stället, eller flytta en av dem");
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
