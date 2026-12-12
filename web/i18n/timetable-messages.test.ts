import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/**
 * The schedule's lesson count as the reader sees it, under the board, on a
 * filtered view and on each saved version. The pages echo the key, so only
 * the real messages show what the sentence says.
 */

const svT = createTranslator({ locale: "sv", messages: sv, namespace: "timetable" });
const enT = createTranslator({ locale: "en", messages: en, namespace: "timetable" });

describe("what a save says of the published lessons (a drag, Justera lektion), in the real words (g565)", () => {
  it("says one calendar lesson in the singular, nothing of the calendar for none (not 0 lessons moved along, g565), and the plural from two", () => {
    expect(svT("editSaved", { count: 1 })).toBe("Lektionen uppdaterad — 1 kalenderlektion flyttades med");
    expect(svT("editSaved", { count: 0 })).toBe("Lektionen uppdaterad");
    expect(svT("editSaved", { count: 3 })).toBe("Lektionen uppdaterad — 3 kalenderlektioner flyttades med");
    expect(enT("editSaved", { count: 1 })).toBe("Lesson updated — 1 calendar lesson moved along");
    expect(enT("editSaved", { count: 0 })).toBe("Lesson updated");
    expect(enT("editSaved", { count: 3 })).toBe("Lesson updated — 3 calendar lessons moved along");
  });
});

describe("who the changed lessons are for, in the real words (g561)", () => {
  it("says how many lessons got new participants, in the singular and the plural, in both languages", () => {
    expect(svT("putBackAudience", { count: 1 })).toBe("1 lektion fick nya deltagare");
    expect(svT("putBackAudience", { count: 4 })).toBe("4 lektioner fick nya deltagare");
    expect(enT("putBackAudience", { count: 1 })).toBe("1 lesson got new participants");
    expect(enT("putBackAudience", { count: 4 })).toBe("4 lessons got new participants");
  });
});

describe("the lesson count", () => {
  it("says one lesson in the singular", () => {
    // A filter down to one lesson read "1 lektioner / vecka".
    expect(svT("lessonCount", { count: 1 })).toBe("1 lektion / vecka");
    expect(enT("lessonCount", { count: 1 })).toBe("1 lesson / week");
  });

  it("still says lessons in the plural for none and from two", () => {
    expect(svT("lessonCount", { count: 0 })).toBe("0 lektioner / vecka");
    expect(svT("lessonCount", { count: 2 })).toBe("2 lektioner / vecka");
    expect(enT("lessonCount", { count: 2 })).toBe("2 lessons / week");
  });
});
