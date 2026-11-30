import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * g553: the sentences of Flytta that carry a number say it right for 0, 1 and many, in both languages. Swedish has "krock" for one and "krockar" for more, "Den som krockar"
 * for one lesson and "De 18 som krockar" for more; English has one/other as well.
 */
const say = (locale: "sv" | "en", key: string, values: Record<string, number | string>) =>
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
    expect(say("sv", "keepLine", { count: 1 })).toBe("Den som krockar ändras inte och står kvar.");
    expect(say("sv", "keepLine", { count: 3 })).toBe("De 3 som krockar ändras inte och står kvar.");
    expect(say("sv", "parkSome", { parkable: 2, rest: 1 })).toBe("2 av dem ställs undan på parkeringen. Den andra står kvar som den är.");
    expect(say("sv", "parkSome", { parkable: 1, rest: 3 })).toBe("1 av dem ställs undan på parkeringen. De andra 3 står kvar som de är.");
    expect(say("sv", "applyGoing", { kind: "shift", count: 1 })).toBe("Flytta den som går");
    expect(say("sv", "applyGoing", { kind: "shift", count: 18 })).toBe("Flytta de 18 som går");
    expect(say("en", "parkAll", { count: 1 })).toBe("The one that clashes is set aside on Parking. Nothing else changes.");
    expect(say("en", "parkAll", { count: 3 })).toBe("The 3 that clash are set aside on Parking. Nothing else changes.");
    expect(say("en", "keepLine", { count: 1 })).toBe("The one that clashes is not changed and stays as it is.");
    expect(say("en", "keepLine", { count: 3 })).toBe("The 3 that clash are not changed and stay as they are.");
    expect(say("en", "parkSome", { parkable: 1, rest: 1 })).toBe("1 of them is set aside on Parking. The other one stays as it is.");
    expect(say("en", "parkSome", { parkable: 2, rest: 3 })).toBe("2 of them are set aside on Parking. The other 3 stay as they are.");
    expect(say("en", "applyGoing", { kind: "shift", count: 1 })).toBe("Move the one that goes");
    expect(say("en", "applyGoing", { kind: "shift", count: 18 })).toBe("Move the 18 that go");
  });

  it("says what the choices are, by kind and in the number: Flytta moves or moves and sets aside, Byt sal and Byt lärare only move, and what was done says how many", () => {
    expect(say("sv", "applyGoing", { kind: "room", count: 1 })).toBe("Byt sal för den som går");
    expect(say("sv", "applyGoing", { kind: "teacher", count: 5 })).toBe("Byt lärare för de 5 som går");
    expect(say("sv", "applyPark", { count: 1 })).toBe("Flytta den som går och ställ undan resten");
    expect(say("sv", "applyPark", { count: 18 })).toBe("Flytta de 18 som går och ställ undan resten");
    expect(say("en", "applyPark", { count: 18 })).toBe("Move the 18 that go and set the rest aside");
    expect(say("sv", "changedSince", { count: 1, askedGoing: 17, going: 18 })).toBe("En lektion som krockade när du prövade gick nu: frågan sa att 17 går, det blev 18. Ångra ställer tillbaka allt.");
    expect(say("sv", "changedSince", { count: 3, askedGoing: 17, going: 20 })).toBe("3 lektioner som krockade när du prövade gick nu: frågan sa att 17 går, det blev 20. Ångra ställer tillbaka allt.");
    expect(say("sv", "blockLeft", { count: 1, blocks: "Språkval" })).toBe("En av lektionerna är med i blocket Språkval: den ställs undan och blocket står kvar utan den. Ångra lägger tillbaka den där den stod, med dess lås.");
    expect(say("sv", "blockLeft", { count: 4, blocks: "Språkval, Elevens val" })).toBe("4 av lektionerna är med i blocken Språkval, Elevens val: de ställs undan en och en och blocken står kvar utan dem. Ångra lägger tillbaka dem där de stod, med deras lås.");
    expect(say("sv", "exemptionEnds", { count: 1 })).toBe("1 lektion har ett undantag med flit som tas bort med låset. Ångra lägger tillbaka det.");
    expect(say("sv", "exemptionEnds", { count: 3 })).toBe("3 lektioner har ett undantag med flit som tas bort med låset. Ångra lägger tillbaka dem.");
    expect(say("sv", "lockReach", { marked: 1, total: 4 })).toBe("Den markerade lektionen blir 4 lektioner: ett lås gäller hela blocket, med de lektioner som står på blockets andra tider.");
    expect(say("sv", "lockReach", { marked: 2, total: 5 })).toBe("De 2 markerade lektionerna blir 5 lektioner: ett lås gäller hela blocket, med de lektioner som står på blockets andra tider.");
  });
});
