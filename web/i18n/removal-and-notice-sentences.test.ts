import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/**
 * Three sentences whose wording a review found wrong and whose components only echo keys in their tests (g656 #8, g502 L-1, g495 L-3):
 * rendered here with the real catalogues in both languages, plurals and all.
 */

const t = (locale: "sv" | "en", namespace: string) =>
  createTranslator({ locale, messages: locale === "sv" ? sv : en, namespace } as never) as unknown as (key: string, values?: Record<string, unknown>) => string;

describe("a change to the template that takes upcoming lessons out of the calendar says the three reasons there are (g656 #8)", () => {
  // propagate-template.ts decides it: the time has begun, the day lies outside the template's weeks, or the lesson already has a lesson that day (NO TWIN).
  it.each([
    [1, "1 kommande lektion tas bort: den skulle hamna på en tid som redan har börjat, utanför mallens veckor eller på en dag där lektionen redan finns i kalendern."],
    [3, "3 kommande lektioner tas bort: de skulle hamna på en tid som redan har börjat, utanför mallens veckor eller på en dag där lektionen redan finns i kalendern."],
  ])("before it is written, in Swedish, for %i lesson(s)", (lessons, sentence) => {
    expect(t("sv", "classTeacher.verdict")("removes", { lessons })).toBe(sentence);
  });

  it.each([
    [1, "1 upcoming lesson is removed: it would land at a time that has already begun, outside the template's weeks or on a day the lesson is already in the calendar."],
    [3, "3 upcoming lessons are removed: they would land at a time that has already begun, outside the template's weeks or on a day the lesson is already in the calendar."],
  ])("before it is written, in English, for %i lesson(s)", (lessons, sentence) => {
    expect(t("en", "classTeacher.verdict")("removes", { lessons })).toBe(sentence);
  });

  it("after it is written, in both languages, with the verb in the past", () => {
    expect(t("sv", "classTeacher.outcome")("removed", { lessons: 1 })).toBe(
      "1 kommande lektion togs bort: den skulle ha hamnat på en tid som redan har börjat, utanför mallens veckor eller på en dag där lektionen redan fanns i kalendern.",
    );
    expect(t("sv", "classTeacher.outcome")("removed", { lessons: 4 })).toContain("de skulle ha hamnat på en tid som redan har börjat, utanför mallens veckor");
    expect(t("en", "classTeacher.outcome")("removed", { lessons: 1 })).toBe(
      "1 upcoming lesson was removed: it would have landed at a time that has already begun, outside the template's weeks or on a day the lesson was already in the calendar.",
    );
    expect(t("en", "classTeacher.outcome")("removed", { lessons: 4 })).toContain("they would have landed at a time that has already begun, outside the template's weeks");
  });
});

describe("the question about reaching families straight away says that a removal sends no notice (g502 L-1)", () => {
  // master-lessons.service.ts remove() sends no SCHEDULE_CHANGED; a move does, to the families and to the lesson's teachers (teacher-notices.ts).
  it("in both languages, beside the notice a move sends", () => {
    expect(t("sv", "directReach")("who")).toContain("När en lektion flyttas får eleverna i den, deras vårdnadshavare och lektionens lärare en notis");
    expect(t("sv", "directReach")("who")).toContain("men inte den som gör ändringen.");
    expect(t("sv", "directReach")("who")).toContain("När du tar bort en hel lektion ur schemat skickas ingen notis, varken till familjerna eller till lärarna.");
    expect(t("en", "directReach")("who")).toContain("When a lesson is moved, the pupils in it, their guardians and the lesson's teachers get a notice");
    expect(t("en", "directReach")("who")).toContain("but not the person who makes the change.");
    expect(t("en", "directReach")("who")).toContain("When you remove a whole lesson from the timetable, no notice is sent, to families or to teachers.");
  });
});

describe("the English hint on room types names its examples in English (g495 L-3)", () => {
  it("says a gym and a woodwork room, not the Swedish room names", () => {
    const hint = (en as unknown as { intake: { gaps: { NO_ROOM_TYPES: { hint: string } } } }).intake.gaps.NO_ROOM_TYPES.hint;
    expect(hint).toContain("(a gym, a woodwork room)");
    expect(hint).not.toMatch(/Slöjd|Gymnastiksal/);
  });
});

/**
 * Sentences the review of U10 changed and no test held (every one of them was put back as it was, and the whole web suite stayed green): the advice after a run that ran out of time, the
 * two refusals the web had no sentence for, and the sentence the question before a change in Direkt opens with.
 */
describe("the advice after a run that ran out of time does not say Kör igen, since the next run of the same week gets the same (g416, g497 L-4)", () => {
  it("says it of a run given less time, and of a slow preparation, in both languages", () => {
    const sv = t("sv", "generate.timeoutAccount.next");
    const en = t("en", "generate.timeoutAccount.next");
    expect(sv("SHORT_CLOCK")).toBe("Den här körningen fick kortare tid än motorn brukar ha, och en körning till på samma vecka får oftast ungefär lika kort tid. Hör av dig till den som driver tjänsten.");
    expect(sv("SLOW_SETUP")).toBe("Förberedelserna tar oftast ungefär lika lång tid vid nästa körning på samma vecka. Hör av dig till den som driver tjänsten.");
    expect(en("SHORT_CLOCK")).toBe("This run was given less time than the engine usually has, and another run on the same week usually gets about as little. Contact whoever runs the service.");
    expect(en("SLOW_SETUP")).toBe("The preparation usually takes about as long on the next run of the same week. Contact whoever runs the service.");
  });
});

describe("the refusals the web had no sentence for (g452 L-2, L-6)", () => {
  it("says that another exam is being planned, in English too, and that a half class must be in its class's year, in both languages", () => {
    expect(t("en", "common.codes")("EXAM_BUSY")).toBe("Another exam is being planned right now. Try again in a moment.");
    expect(t("sv", "common.codes")("HALF_IN_OTHER_YEAR")).toBe("En halvklass måste ligga i samma läsår som sin klass.");
    expect(t("en", "common.codes")("HALF_IN_OTHER_YEAR")).toBe("A half class must be in the same school year as its class.");
  });
});

describe("the word the school has not got: the check that tries a time against the rules is called kontrollen, and nothing the reader sees says domaren (g519 L-4)", () => {
  it("is not in either catalogue or in the handbook", () => {
    const words = (value: unknown): string[] => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(words) : []);
    expect(words(sv).filter((sentence) => /domare/i.test(sentence))).toEqual([]);
    expect(words(en).filter((sentence) => /\bthe judge\b/i.test(sentence))).toEqual([]);
    expect(readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")).not.toMatch(/domare/i);
  });
});

describe("the question before a change in Direkt says that a publication covers the period, in English too (g502 L-2)", () => {
  it("names the period of the latest publication that has not ended, and not of the timetable", () => {
    const values = { from: "2026-08-01", to: "2027-06-11" };
    expect(t("en", "directReach")("published", values)).toBe("The school publishes in Direkt mode, and a publication covers 2026-08-01–2027-06-11. A change moves or removes the published lessons in the calendar at once.");
    expect(t("sv", "directReach")("published", values)).toBe("Skolan publicerar i läget Direkt, och en publicering gäller 2026-08-01–2027-06-11. En ändring flyttar eller tar bort de publicerade lektionerna i kalendern på en gång.");
  });
});
