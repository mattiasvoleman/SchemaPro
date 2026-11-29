import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/**
 * The question of a restore that would take hand work (E9, g531 L-5), as the reader hears it: rendered with the real catalogues in both languages. The component
 * tests echo or match fragments; this one fixes what each sentence says with which numbers, and the values each sentence is given by the pages that ask it:
 * Versioner (components/schedule/versions-dialog.tsx) and the Ångra of a Ta in (lib/use-hand-work-ask.tsx), which passes `{ handChanged }` to the pupil-move sentence and
 * `{ removed, handChanged }` to the one for rows that go. A sentence that wants another name than the one a page gives it is not said: next-intl answers with the key.
 */

const t = (locale: "sv" | "en") =>
  createTranslator({ locale, messages: locale === "sv" ? sv : en, namespace: "timetable" } as never) as unknown as (key: string, values?: Record<string, unknown>) => string;

describe("versionRestoreLapseBody: no row goes, a pupil's move for the day is let go on the rows that stay", () => {
  it("is said with `handChanged`, the name use-hand-work-ask.tsx gives it", () => {
    expect(t("sv")("versionRestoreLapseBody", { handChanged: 1 })).toContain("1 lektion berörs: elevens flytt släpps");
    expect(t("sv")("versionRestoreLapseBody", { handChanged: 3 })).toContain("3 lektioner berörs: elevens flytt släpps");
    expect(t("en")("versionRestoreLapseBody", { handChanged: 1 })).toContain("1 lesson is affected: the pupil’s move is let go");
    expect(t("en")("versionRestoreLapseBody", { handChanged: 3 })).toContain("3 lessons are affected: the pupil’s move is let go");
  });
});

describe("versionRestoreHandWorkBody: rows go, and some of them were worked on", () => {
  it("says how many go and how many of them were worked on, one and many", () => {
    expect(t("sv")("versionRestoreHandWorkBody", { removed: 28, handChanged: 10 })).toContain("tar bort 28 publicerade lektioner. 10 av dem har en vikarie");
    expect(t("sv")("versionRestoreHandWorkBody", { removed: 1, handChanged: 1 })).toContain("tar bort 1 publicerad lektion. 1 av dem har en vikarie");
    expect(t("en")("versionRestoreHandWorkBody", { removed: 28, handChanged: 10 })).toContain("takes 28 published lessons off the calendar. 10 of them have a substitute");
    expect(t("en")("versionRestoreHandWorkBody", { removed: 1, handChanged: 1 })).toContain("takes 1 published lesson off the calendar. 1 of them has a substitute");
  });
});

describe("versionRestoreMixedBody: rows go, and other rows stay and let a pupil's move go", () => {
  it("puts each of the three numbers where it belongs, in both languages, one and many", () => {
    const mixed = (locale: "sv" | "en", values: Record<string, number>) => t(locale)("versionRestoreMixedBody", values);
    expect(mixed("sv", { removed: 5, gone: 2, lapsed: 3 })).toContain("tar bort 5 publicerade lektioner. 2 av dem har en vikarie");
    expect(mixed("sv", { removed: 5, gone: 2, lapsed: 3 })).toContain("på 3 lektioner som blir kvar släpps elevens flytt");
    expect(mixed("sv", { removed: 1, gone: 1, lapsed: 1 })).toContain("tar bort 1 publicerad lektion. 1 av dem har en vikarie");
    expect(mixed("sv", { removed: 1, gone: 1, lapsed: 1 })).toContain("på 1 lektion som blir kvar släpps elevens flytt");
    expect(mixed("en", { removed: 5, gone: 2, lapsed: 3 })).toContain("takes 5 published lessons off the calendar. 2 of them have a substitute");
    expect(mixed("en", { removed: 5, gone: 2, lapsed: 3 })).toContain("on 3 lessons that stay the pupil’s move is let go");
    expect(mixed("en", { removed: 1, gone: 1, lapsed: 1 })).toContain("takes 1 published lesson off the calendar. 1 of them has a substitute");
    expect(mixed("en", { removed: 1, gone: 1, lapsed: 1 })).toContain("on 1 lesson that stays the pupil’s move is let go");
  });
});

describe("versionRestoredTold: how many people a restore told, said under the toast", () => {
  it("counts people, one and many, in both languages", () => {
    expect(t("sv")("versionRestoredTold", { count: 1 })).toBe("1 person fick besked.");
    expect(t("sv")("versionRestoredTold", { count: 220 })).toBe("220 personer fick besked.");
    expect(t("en")("versionRestoredTold", { count: 1 })).toBe("1 person was told.");
    expect(t("en")("versionRestoredTold", { count: 220 })).toBe("220 people were told.");
  });
});
