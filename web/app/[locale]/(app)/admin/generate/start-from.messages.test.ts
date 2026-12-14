import { IntlMessageFormat } from "intl-messageformat";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * The sentences of Utgå från ett schema (M9) as a school reads them: every key has both languages, every placeholder is filled by the
 * values the page gives it, and the plural forms say a count right in Swedish and in English. The page's own tests echo the keys; this
 * is what the catalogue makes of them.
 */

type Catalogue = Record<string, unknown>;
const generate = (messages: unknown): Catalogue => (messages as { generate: Catalogue }).generate;
const say = (messages: unknown, locale: string, path: string[], values: Record<string, unknown>): string => {
  let node: unknown = generate(messages);
  for (const part of path) node = (node as Catalogue)[part];
  return new IntlMessageFormat(node as string, locale).format(values) as string;
};

const START_KEYS = Object.keys(generate(sv)).filter((key) => key.startsWith("start"));

describe("the catalogue of Utgå från ett schema", () => {
  it("has the same keys in both languages, nested ones included", () => {
    const flat = (node: unknown, prefix = ""): string[] =>
      typeof node === "object" && node !== null
        ? Object.entries(node).flatMap(([key, value]) => flat(value, `${prefix}${key}.`))
        : [prefix.slice(0, -1)];
    const only = (messages: unknown) => flat(Object.fromEntries(START_KEYS.map((key) => [key, generate(messages)[key]]))).sort();
    expect(only(en)).toEqual(only(sv));
    expect(START_KEYS.length).toBeGreaterThan(15);
  });

  it("has a sentence for every reason a lesson of the schedule can be left out", () => {
    for (const reason of ["NO_SUCCESSOR", "NO_POST", "NOT_IN_WEEK", "OTHER_WEEKS", "AMBIGUOUS", "NOT_STARTABLE", "MORE_THAN_ASKED", "OTHER_LENGTH", "TEACHER_CHANGED", "BLOCK_OPEN"]) {
      for (const [messages, locale] of [[sv, "sv"], [en, "en"]] as const) {
        const said = say(messages, locale, ["startDrop", reason], { count: 8 });
        expect(said, `${locale} ${reason}`).toContain("8");
        expect(said).not.toMatch(/[{}]/);
      }
    }
  });

  it("says of a run that wrote nothing that no lesson was removed: what it would have let go stands as before", () => {
    const reasons = say(sv, "sv", ["startDrop", "TEACHER_CHANGED"], { count: 2 });
    expect(say(sv, "sv", ["startNoteHoldReleasedUnwritten"], { count: 2, reasons })).toBe(
      "2 lektioner av de lagda skulle ha släppts: 2 hade en annan lärare än den posten har nu. Motorn lade inget schema, så ingen lektion är borttagen: allt står kvar som förut.",
    );
    expect(say(en, "en", ["startNoteHoldReleasedUnwritten"], { count: 1, reasons: "x" })).toContain("1 lesson of those laid would have been let go: x. The engine laid no timetable, so no lesson was removed");
  });

  it("says the lessons Håll resten let go of as lessons let go, with the plural of one right, and the reasons in the sentence", () => {
    const reasons = say(sv, "sv", ["startDrop", "TEACHER_CHANGED"], { count: 2 });
    expect(say(sv, "sv", ["startNoteHoldReleased"], { count: 3, reasons })).toBe(
      "3 lektioner av de lagda släpptes: 2 hade en annan lärare än den posten har nu. Det posterna sedan saknade fick motorn att lägga.",
    );
    expect(say(sv, "sv", ["startNoteHoldReleased"], { count: 1, reasons })).toContain("1 lektion av de lagda släpptes: ");
    expect(say(en, "en", ["startNoteHoldReleased"], { count: 1, reasons: "x" })).toContain("1 lesson of those laid was let go: x.");
    expect(say(en, "en", ["startNoteHoldReleased"], { count: 4, reasons: "x" })).toContain("4 lessons of those laid were let go: x.");
  });

  it("does not say that a post the run does not lay is locked: a post placed by hand or following another block is not in the week either", () => {
    // The gateway leaves a post out of the week when every lesson of it is answered by a lock or a förläggning, and a mirrored follower
    // block is written at its leader's times: its lessons are NOT_IN_WEEK, whichever of the three it was.
    expect(say(sv, "sv", ["startDrop", "NOT_IN_WEEK"], { count: 4 })).toMatch(/förlagda/);
    expect(say(sv, "sv", ["startDrop", "NOT_IN_WEEK"], { count: 4 })).toMatch(/annat block/);
    expect(say(en, "en", ["startDrop", "NOT_IN_WEEK"], { count: 4 })).toMatch(/placed by hand/);
    expect(say(en, "en", ["startDrop", "NOT_IN_WEEK"], { count: 4 })).toMatch(/another block/);
  });

  it("says the counts of a run in whole sentences, with the plural of one lesson right", () => {
    expect(say(sv, "sv", ["startNoteCounts"], { total: 180, held: 171, moved: 9, laid: 0 })).toBe(
      "Av 180 lektioner som motorn lade hölls 171 där de låg, 9 flyttades och 0 lades nya. Låsta och förlagda lektioner räknas inte med.",
    );
    expect(say(sv, "sv", ["startNoteCounts"], { total: 1, held: 1, moved: 0, laid: 0 })).toContain("Av 1 lektion som motorn lade hölls");
    expect(say(en, "en", ["startNoteCounts"], { total: 180, held: 171, moved: 9, laid: 0 })).toBe(
      "Of 180 lessons the engine laid, 171 were held where they were, 9 were moved and 0 were laid new. Locked and placed lessons are not counted.",
    );
    expect(say(en, "en", ["startNoteCounts"], { total: 1, held: 1, moved: 0, laid: 0 })).toContain("Of 1 lesson the engine laid,");
  });

  it("says what Håll resten did in whole sentences, with the plural of one lesson right and nothing about lessons that moved", () => {
    expect(say(sv, "sv", ["startNoteHoldCounts"], { held: 171, laid: 9 })).toBe("171 lektioner hölls kvar på sin plats, och motorn lade 9 lektioner till.");
    expect(say(sv, "sv", ["startNoteHoldCounts"], { held: 1, laid: 1 })).toBe("1 lektion hölls kvar på sin plats, och motorn lade 1 lektion till.");
    expect(say(en, "en", ["startNoteHoldCounts"], { held: 171, laid: 9 })).toBe("171 lessons were held in place, and the engine laid 9 lessons more.");
    expect(say(en, "en", ["startNoteHoldCounts"], { held: 1, laid: 1 })).toBe("1 lesson was held in place, and the engine laid 1 lesson more.");
  });

  it("says that Håll resten found nothing to hold and the engine laid the whole week, with the plural of one lesson right, and that the choice itself says it comes to the same as From the start", () => {
    expect(say(sv, "sv", ["startNoteHoldNone"], { laid: 180 })).toBe("Inget låg ännu att hålla kvar, så motorn lade hela veckan: 180 lektioner.");
    expect(say(sv, "sv", ["startNoteHoldNone"], { laid: 1 })).toBe("Inget låg ännu att hålla kvar, så motorn lade hela veckan: 1 lektion.");
    expect(say(en, "en", ["startNoteHoldNone"], { laid: 180 })).toBe("Nothing was laid yet to hold, so the engine laid the whole week: 180 lessons.");
    expect(generate(sv)["startHoldBody"]).toMatch(/Ligger inget ännu lägger motorn hela veckan, som vid Från början/);
    expect(generate(en)["startHoldBody"]).toMatch(/If nothing is laid yet the engine lays the whole week, as with From nothing/);
  });

  it("says that Håll resten is the choice that locks, and that what no longer fits stays and shows as a clash", () => {
    expect(generate(sv)["startHint"]).toMatch(/Håll resten är det enda valet som låser/);
    expect(generate(en)["startHint"]).toMatch(/Hold the rest is the one choice that locks/);
    expect(generate(sv)["startHoldBody"]).toMatch(/krock på brädet/);
    expect(generate(en)["startHoldBody"]).toMatch(/clash on the board/);
  });

  it("names what a run started from, and the saved version by the name the school gave it", () => {
    for (const source of ["CURRENT", "PREVIOUS_YEAR", "VERSION", "HOLD_REST"]) {
      expect(say(sv, "sv", ["startNoteSource", source], {})).toBeTruthy();
      expect(say(en, "en", ["startNoteSource", source], {})).toBeTruthy();
    }
    expect(say(sv, "sv", ["startNoteSourceNamed"], { name: "Före ändringen" })).toBe("den sparade versionen ”Före ändringen”");
    expect(say(sv, "sv", ["startNoteTitle"], { what: "årets grundschema" })).toBe("Utgick från årets grundschema.");
    // An engine that could not start from the schedule asks, it does not claim: the line is not "Utgick från".
    expect(say(sv, "sv", ["startNoteAsked"], { what: "årets grundschema" })).toBe("Du bad om att utgå från årets grundschema.");
    expect(say(en, "en", ["startNoteAsked"], { what: "this year's grundschema" })).toBe("You asked to start from this year's grundschema.");
  });

  it("lists a saved version with its name, its date and its lessons", () => {
    expect(say(sv, "sv", ["startVersionOption"], { name: "V1", date: "24 nov. 2026", count: 150 })).toBe("V1 · 24 nov. 2026 · 150 lektioner");
    expect(say(en, "en", ["startVersionOption"], { name: "V1", date: "24 Nov 2026", count: 1 })).toBe("V1 · 24 Nov 2026 · 1 lesson");
  });

  it("says that the grundschema is not a lock, in the card's own text, so that a school that reads 'hålls' as 'låst' is told otherwise", () => {
    expect(generate(sv)["startHint"]).toMatch(/inget lås/);
    expect(generate(en)["startHint"]).toMatch(/not a lock/);
  });

  it("says that the choice is for the run and not for the timetable proposals", () => {
    expect(generate(sv)["startHint"]).toMatch(/[Ss]chemaförslagen/);
    expect(generate(en)["startHint"]).toMatch(/timetable proposals/);
  });
});
