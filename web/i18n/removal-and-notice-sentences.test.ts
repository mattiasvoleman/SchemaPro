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
  // master-lessons.service.ts remove() sends no SCHEDULE_CHANGED; a move does.
  it("in both languages, beside the notice a move sends", () => {
    expect(t("sv", "directReach")("who")).toContain("När en lektion flyttas får eleverna i den och deras vårdnadshavare en notis");
    expect(t("sv", "directReach")("who")).toContain("En lektion som du tar bort ur schemat ger ingen notis.");
    expect(t("en", "directReach")("who")).toContain("When a lesson is moved, the pupils in it and their guardians get a notice");
    expect(t("en", "directReach")("who")).toContain("A lesson you remove from the timetable gives no notice.");
  });
});

describe("the English hint on room types names its examples in English (g495 L-3)", () => {
  it("says a gym and a woodwork room, not the Swedish room names", () => {
    const hint = (en as unknown as { intake: { gaps: { NO_ROOM_TYPES: { hint: string } } } }).intake.gaps.NO_ROOM_TYPES.hint;
    expect(hint).toContain("(a gym, a woodwork room)");
    expect(hint).not.toMatch(/Slöjd|Gymnastiksal/);
  });
});
