import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import { handWorkWords, lapsedOf } from "@/lib/hand-work-words";
import { handWorkOf } from "@/lib/board-fill";
import { ApiError } from "@/lib/api";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * What the second question of a restore says (lib/hand-work-words.ts), for the numbers the gateway sends, and said with the real catalogues: a sentence that is given
 * another name than the one it wants is not said, and next-intl answers with the key, which no test that echoes keys will see.
 */
const said = (locale: "sv" | "en", work: Parameters<typeof handWorkWords>[0]) => {
  const t = createTranslator({ locale, messages: locale === "sv" ? sv : en, namespace: "timetable" } as never) as unknown as (key: string, values?: Record<string, unknown>) => string;
  const words = handWorkWords(work);
  return { title: t(words.title), body: t(words.body, words.values) };
};

describe("handWorkWords", () => {
  it("says rows that go, with how many of them were worked on, when no row only lets go of a pupil's move", () => {
    expect(said("sv", { removed: 28, handChanged: 10, lapsed: 0 })).toEqual({
      title: "Lektioner som någon har arbetat med tas bort",
      body: expect.stringContaining("tar bort 28 publicerade lektioner. 10 av dem har en vikarie"),
    });
  });

  it("says only the pupil's move when every one of them is a row that stays, whatever number of rows go", () => {
    for (const removed of [0, 28]) {
      const words = said("sv", { removed, handChanged: 3, lapsed: 3 });
      expect(words.title).toBe("Flyttade elever släpps");
      expect(words.body).toContain("3 lektioner berörs: elevens flytt släpps");
      expect(words.body).not.toMatch(/tar bort/);
    }
  });

  it("says both, each with its own number, when both", () => {
    expect(said("sv", { removed: 5, handChanged: 5, lapsed: 3 }).body).toMatch(/tar bort 5 publicerade lektioner\. 2 av dem har .* på 3 lektioner som blir kvar släpps elevens flytt/);
    expect(said("en", { removed: 5, handChanged: 5, lapsed: 3 }).body).toMatch(/takes 5 published lessons off the calendar\. 2 of them have .* on 3 lessons that stay the pupil’s move is let go/);
  });

  it("reads a gateway from before `lapsed` as it was read: rows taken off say the old text, and no row taken off says the pupil's move", () => {
    expect(lapsedOf({ removed: 28, handChanged: 10 })).toBe(0);
    expect(lapsedOf({ removed: 0, handChanged: 2 })).toBe(2);
    expect(said("sv", { removed: 28, handChanged: 10 }).body).toContain("10 av dem har en vikarie");
    expect(said("sv", { removed: 0, handChanged: 2 }).body).toContain("2 lektioner berörs");
  });
});

describe("handWorkOf", () => {
  const refusal = (params: Record<string, number>) => new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", params);

  it("carries `lapsed` when the gateway sends it, and leaves it out when it does not", () => {
    expect(handWorkOf(refusal({ removed: 12, moved: 3, handChanged: 4, lapsed: 1 }))).toEqual({ removed: 12, moved: 3, handChanged: 4, lapsed: 1 });
    expect(handWorkOf(refusal({ removed: 12, moved: 3, handChanged: 4 }))).toEqual({ removed: 12, moved: 3, handChanged: 4 });
  });
});
