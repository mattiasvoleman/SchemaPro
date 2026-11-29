import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * g553: the sentences of Flytta that carry a number say it right for 0, 1 and many, in both languages. Swedish has "krock" for one and "krockar" for more, "Den som krockar"
 * for one lesson and "De 18 som krockar" for more; English has one/other as well.
 */
const say = (locale: "sv" | "en", key: string, values: Record<string, number>) =>
  createTranslator({ locale, messages: locale === "sv" ? sv : en, namespace: "massEdit" })(key as never, values as never);

describe("Flytta: the numbers in the sentences", () => {
  it.each([
    [0, 0, "0 går, inga krockar"],
    [1, 1, "1 går, 1 krock"],
    [18, 2, "18 går, 2 krockar"],
  ])("says the answer in Swedish for %i going and %i clashing", (going, clashing, sentence) => {
    expect(say("sv", "answer", { going, clashing })).toBe(sentence);
  });

  it.each([
    [0, 0, "0 go, no clashes"],
    [1, 1, "1 go, 1 clash"],
    [18, 2, "18 go, 2 clashes"],
  ])("says the answer in English for %i going and %i clashing", (going, clashing, sentence) => {
    expect(say("en", "answer", { going, clashing })).toBe(sentence);
  });

  it("says one lesson in the singular where it is one, and many in the plural, in the sentences about what happens to the ones that clash", () => {
    expect(say("sv", "parkAll", { count: 1 })).toBe("Den som krockar ställs undan på parkeringen. Ingenting annat ändras.");
    expect(say("sv", "parkAll", { count: 3 })).toBe("De 3 som krockar ställs undan på parkeringen. Ingenting annat ändras.");
    expect(say("sv", "parkNone", { count: 1 })).toBe("Den som krockar står kvar som den är.");
    expect(say("sv", "parkNone", { count: 3 })).toBe("De 3 som krockar står kvar som de är.");
    expect(say("sv", "parkSome", { parkable: 2, rest: 1 })).toBe("2 av dem ställs undan på parkeringen. Den andra står kvar som den är.");
    expect(say("sv", "parkSome", { parkable: 1, rest: 3 })).toBe("1 av dem ställs undan på parkeringen. De andra 3 står kvar som de är.");
    expect(say("sv", "applyGoing", { count: 1 })).toBe("Flytta den som går");
    expect(say("sv", "applyGoing", { count: 18 })).toBe("Flytta de 18 som går");
    expect(say("en", "parkAll", { count: 1 })).toBe("The one that clashes is set aside on Parking. Nothing else changes.");
    expect(say("en", "parkAll", { count: 3 })).toBe("The 3 that clash are set aside on Parking. Nothing else changes.");
    expect(say("en", "parkNone", { count: 1 })).toBe("The one that clashes stays as it is.");
    expect(say("en", "parkNone", { count: 3 })).toBe("The 3 that clash stay as they are.");
    expect(say("en", "parkSome", { parkable: 1, rest: 1 })).toBe("1 of them is set aside on Parking. The other one stays as it is.");
    expect(say("en", "parkSome", { parkable: 2, rest: 3 })).toBe("2 of them are set aside on Parking. The other 3 stay as they are.");
    expect(say("en", "applyGoing", { count: 1 })).toBe("Move the one that goes");
    expect(say("en", "applyGoing", { count: 18 })).toBe("Move the 18 that go");
  });
});
