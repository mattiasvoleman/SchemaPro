import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * F1: the user manual's 3.9 (Ditt första schema) holds the numbers it gives for the board's way to a first schedule to the code that
 * has them, and 3.7 and the card Så gick tiden point to it by the name it has.
 *
 * What 3.9 says about a school's week (the measurements, in M10's report) is a measurement and not a promise, and no test can hold a
 * measurement to the code. What it says about the program is held here: the most bricks one round holds (the DTO's), the most a question
 * to the engine is about, the time a proposal is given and the time Ta in is given, and the most lessons the choice to move moves. The
 * labels in 3.9 are held in manual-pilotkit.test.ts, which reads the same stretch of the chapter.
 *
 * The check is a function over the manual's text and the catalogues, and the last describe proves it on copies with one fault each.
 */

const ROOT = join(__dirname, "..", "..");
const MANUAL = readFileSync(join(ROOT, "docs", "manual", "anvandarmanual.html"), "utf8");
const source = (...path: string[]): string => readFileSync(join(ROOT, "src", ...path), "utf8");
const DTO = source("board-fill", "dto", "fill.dto.ts");
const SERVICE = source("board-fill", "board-fill.service.ts");
const ASK = source("board-fill", "ask-engine.service.ts");

const decode = (text: string): string => text.replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const flat = (markup: string): string => decode(markup.replace(/<[^>]+>/g, " "));

const between = (manual: string, from: string, to: string): string => {
  const start = manual.indexOf(from);
  const end = manual.indexOf(to, start);
  return start < 0 || end < 0 ? "" : manual.slice(start, end);
};

/** A number a source file names, as it is written there (`20_000`) and read as a number. */
function constant(file: string, name: string): number {
  const value = new RegExp(`export const ${name} = ([\\d_]+)`).exec(file)?.[1];
  return value === undefined ? Number.NaN : Number(value.replace(/_/g, ""));
}

const WORDS: Readonly<Record<number, string>> = { 1: "en", 2: "två", 3: "tre" };

interface World {
  /** The sources the numbers are read from. */
  dto: string;
  service: string;
  ask: string;
  /** The card's sentences, in both languages. */
  cards: { sv: string; en: string };
  /** The dialog's sentence about the order of the rounds (`fillDialog.roundsPlan`). */
  rounds: string;
}
const REAL: World = {
  dto: DTO,
  service: SERVICE,
  ask: ASK,
  cards: { sv: sv.generate.timeoutAccount.next.TIGHT_WEEK, en: en.generate.timeoutAccount.next.TIGHT_WEEK },
  rounds: sv.fillDialog.roundsPlan,
};

/**
 * The sentences 3.9 stands on, by their words. A measurement cannot be held to the code, but a sentence that is struck or turned round
 * (the advice not to hold the board's lessons, the order of the rounds, that the time is an estimate) can be held to being there.
 */
const KEPT = [
  "Frigör tid",
  "Håll därför inte brädets lektioner i hopp om att motorn lägger resten",
  "Lägg färdigt för hand på brädet",
  "Mätningen hittade ingen väg som lägger en skola av den här formen hela vägen",
  "Tiden är uppskattad och inget löfte",
  "tar en årskurs i taget, den högsta först",
] as const;

/** What 3.9 calls a place or a choice in the program, in the one message that says it (the labels in `<span class="ui">` are held by manual-pilotkit.test.ts). */
const NAMES: ReadonlyArray<readonly [string, string]> = [
  ["Blev över", sv.fillDialog.leftTitle],
  ["Får lektioner som redan ligger flyttas?", sv.fillDialog.mayMove],
  ["Möjliga tider", sv.boardTray.timesTitle],
  ["Marginal mellan lektioner", sv.frameTimes.changeover.replace(/ \(minuter\)$/, "")],
];

/** What is wrong with 3.9, 3.7 or the card, as sentences; empty when nothing is. */
function problemsOf(manual: string, world: World = REAL): string[] {
  const problems: string[] = [];
  const s39 = flat(between(manual, '<h3 id="s39"', "</section>"));
  const s37 = flat(between(manual, '<h3 id="s37"', '<h3 id="s38"'));
  if (s39 === "") return ["the manual has no section 3.9 (id s39)"];
  if (!manual.includes('<span class="num">3.9</span>Ditt första schema</h3>')) problems.push("3.9 is not called Ditt första schema");
  if (manual.indexOf('<h3 id="s39"') < manual.indexOf('<h3 id="s38"')) problems.push("3.9 stands before 3.8");

  const roundMax = constant(world.dto, "FILL_MAX_BRICKS");
  if (!s39.includes(`med högst ${roundMax} brickor i varje omgång`)) problems.push(`3.9 does not say that a round holds at most ${roundMax} bricks, as the gateway does`);

  const askMax = constant(world.ask, "FILL_ASK_MAX_BRICKS");
  if (!s39.includes(`Högst ${askMax} brickor i en fråga`)) problems.push(`3.9 does not say that a question to the engine is about at most ${askMax} bricks, as the gateway does`);

  const budget = constant(world.service, "FILL_BUDGET_MS") / 1000;
  if (!s39.includes(`högst ${budget} sekunder att föreslå`)) problems.push(`3.9 does not say that a proposal is given ${budget} seconds, as the gateway gives it`);

  const ceiling = constant(world.service, "FILL_APPLY_CEILING_MS") / 60_000;
  if (!s39.includes(`(en omgång får ${WORDS[ceiling] ?? "?"})`)) problems.push(`3.9 does not say that Ta in is given ${ceiling} minutes, as the gateway gives it`);

  const moved = constant(world.dto, "FILL_MAX_MOVED");
  if (!s39.includes(`högst ${moved} i allt`)) problems.push(`3.9 does not say that the choice to move moves at most ${moved} lessons, as the gateway holds it`);

  for (const sentence of KEPT) if (!s39.includes(sentence)) problems.push(`3.9 does not say: "${sentence}"`);
  for (const [name, message] of NAMES) {
    if (!s39.includes(name)) problems.push(`3.9 does not name "${name}"`);
    if (message !== name) problems.push(`the program says "${message}", and 3.9 says "${name}"`);
  }
  // 3.9 says the highest year goes first: so must the dialog (roundsPlan), or the manual is describing another order than the one the program takes.
  if (!world.rounds.includes("den högsta först")) problems.push("the dialog no longer says that the rounds take the highest year first");

  if (!s37.includes("hur du då lägger ett första schema med brädet, står i 3.9")) problems.push("3.7's warning before step 9 does not point to 3.9");
  if (!s37.includes("säger 3.9 hur du ändå får ett första schema")) problems.push("3.7's step 9 does not point to 3.9");
  for (const language of ["sv", "en"] as const) {
    if (!world.cards[language].includes("3.9 Ditt första schema")) problems.push(`the card Så gick tiden (${language}) does not point to 3.9 by its name`);
  }
  return problems;
}

describe("the manual's 3.9 (Ditt första schema) says what the gateway holds, and 3.7 and the card point to it", () => {
  it("holds against the gateway's numbers and the catalogues", () => {
    expect(problemsOf(MANUAL)).toEqual([]);
  });

  it("reads the numbers it checks from the sources, so that a name that moved is a failure and not a pass", () => {
    for (const [file, name] of [
      [DTO, "FILL_MAX_BRICKS"],
      [DTO, "FILL_MAX_MOVED"],
      [ASK, "FILL_ASK_MAX_BRICKS"],
      [SERVICE, "FILL_BUDGET_MS"],
      [SERVICE, "FILL_APPLY_CEILING_MS"],
    ] as const) {
      expect(Number.isFinite(constant(file, name))).toBe(true);
    }
  });
});

describe("the check finds what it is for", () => {
  const inSection =
    (change: (section: string) => string) =>
    (manual: string): string => {
      const section = between(manual, '<h3 id="s39"', "</section>");
      return manual.replace(section, change(section));
    };
  const faults: Array<[string, (manual: string) => string]> = [
    ["a round that holds another number than the gateway's", inSection((x) => x.replace("med högst 160 brickor i varje omgång", "med högst 80 brickor i varje omgång"))],
    ["a question about another number than the gateway's", inSection((x) => x.replace("Högst 80 brickor i en fråga", "Högst 60 brickor i en fråga"))],
    ["a proposal given another time than the gateway gives it", inSection((x) => x.replace("högst 20 sekunder att föreslå", "högst 60 sekunder att föreslå"))],
    ["a Ta in given another time than the gateway gives it", inSection((x) => x.replace("(en omgång får två)", "(en omgång får tre)"))],
    ["a move that moves another number than the gateway's", inSection((x) => x.replace("högst 30 i allt", "högst 50 i allt"))],
    ["the advice not to hold the board's lessons struck", inSection((x) => x.replace(/Håll därför inte brädets lektioner i hopp om att motorn lägger\s+resten\./, ""))],
    ["the order of the rounds turned round", inSection((x) => x.replace("tar en årskurs i taget,\n      den högsta först", "tar en årskurs i taget,\n      den lägsta först"))],
    ["the estimate's own warning struck", inSection((x) => x.replace("Tiden är uppskattad och inget löfte.", ""))],
    ["a choice called by a name the dialog does not have", inSection((x) => x.replace("Får lektioner som redan ligger flyttas?", "Låt redan lagda lektioner få flyttas"))],
    ["3.9 gone", (m) => m.replace('<h3 id="s39"', '<h3 id="s39x"')],
    ["3.9 renamed", (m) => m.replace('<span class="num">3.9</span>Ditt första schema</h3>', '<span class="num">3.9</span>Första schemat</h3>')],
    ["3.7's warning with no pointer", (m) => m.replace("står i 3.9.", "står i 3.8.")],
    ["3.7's step 9 with no pointer", (m) => m.replace("säger 3.9 hur du ändå får", "säger 3.8 hur du ändå får")],
  ];
  for (const [name, mutate] of faults) {
    it(`finds ${name}`, () => {
      const mutated = mutate(MANUAL);
      expect(mutated).not.toBe(MANUAL);
      expect(problemsOf(mutated)).not.toEqual([]);
    });
  }

  it("finds a card that no longer points to 3.9", () => {
    const cards = { sv: REAL.cards.sv.replace("3.9 Ditt första schema", "3.8"), en: REAL.cards.en };
    expect(problemsOf(MANUAL, { ...REAL, cards })).toEqual(["the card Så gick tiden (sv) does not point to 3.9 by its name"]);
  });

  it("finds a gateway that moved a number the manual gives", () => {
    const dto = DTO.replace("export const FILL_MAX_BRICKS = 160;", "export const FILL_MAX_BRICKS = 200;");
    expect(dto).not.toBe(DTO);
    expect(problemsOf(MANUAL, { ...REAL, dto })).toEqual(["3.9 does not say that a round holds at most 200 bricks, as the gateway does"]);
  });
});
