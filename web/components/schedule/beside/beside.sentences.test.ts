import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * What is said when the view beside the board is shown (g652 F8), in the real catalogues: the board's status line and the overview's own live region. The page tests print keys.
 * Where the view went is a word of the sentence, since below 1536 px it is under the board and out of sight, and a reader who is told "beside" looks in the wrong place.
 */
const board = (locale: "sv" | "en") => createTranslator({ locale, messages: locale === "sv" ? sv : en, namespace: "boardKeys" });
const overview = (locale: "sv" | "en") => createTranslator({ locale, messages: locale === "sv" ? sv : en, namespace: "timetable" });

describe.each([
  ["board's status line", (locale: "sv" | "en", where: string) => board(locale)("beside", { lesson: "Matematik 7A", where })],
  ["overview's live region", (locale: "sv" | "en", where: string) => overview(locale)("overviewBeside", { lesson: "Matematik 7A", where })],
] as const)("the %s", (_name, say) => {
  it("says under the board, or beside it, in Swedish", () => {
    expect(say("sv", "below")).toBe("Visar Matematik 7A under brädet.");
    expect(say("sv", "beside")).toBe("Visar Matematik 7A bredvid brädet.");
  });

  it("says below the board, or beside it, in English", () => {
    expect(say("en", "below")).toBe("Showing Matematik 7A below the board.");
    expect(say("en", "beside")).toBe("Showing Matematik 7A beside the board.");
  });

  it("says beside for a value it does not know (a page that cannot be asked)", () => {
    expect(say("sv", "")).toBe("Visar Matematik 7A bredvid brädet.");
  });
});
