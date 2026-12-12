import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/**
 * What a restore would break, as the reader hears it (R1, g480 L-3): the real catalogues in both languages, with the values components/schedule/versions-dialog.tsx
 * (RestoreCheckNotice) gives each sentence. The dialog's tests find the sentences by their words; this fixes what each says, with which numbers, one and many.
 */

const t = (locale: "sv" | "en") =>
  createTranslator({ locale, messages: locale === "sv" ? sv : en, namespace: "timetable" } as never) as unknown as (key: string, values?: Record<string, unknown>) => string;

describe("versionRestoreCheckTitle: how many of the version's lessons stand against the rules", () => {
  it("counts one and many, and says of how many", () => {
    expect(t("sv")("versionRestoreCheckTitle", { breaking: 1, asked: 40 })).toBe("1 lektion av 40 i versionen står mot reglerna");
    expect(t("sv")("versionRestoreCheckTitle", { breaking: 12, asked: 340 })).toBe("12 lektioner av 340 i versionen står mot reglerna");
    expect(t("en")("versionRestoreCheckTitle", { breaking: 1, asked: 40 })).toBe("Of the version's 40 lessons, 1 breaks the rules");
    expect(t("en")("versionRestoreCheckTitle", { breaking: 12, asked: 340 })).toBe("Of the version's 340 lessons, 12 break the rules");
  });
});

describe("versionRestoreCheckRule: a rule and how many lessons stand against it", () => {
  it("names the rules a school thinks of, and every other the judge has, and none by its code", () => {
    const rule = (locale: "sv" | "en", reason: string) => t(locale)("versionRestoreCheckRule", { reason, count: 3 });
    expect(rule("sv", "FRAME")).toBe("ramtid 3");
    expect(rule("sv", "LUNCH")).toBe("lunch 3");
    expect(rule("sv", "AVAILABILITY")).toBe("tillgänglighet 3");
    expect(rule("sv", "CHANGEOVER")).toBe("ombyte 3");
    expect(rule("en", "FRAME")).toBe("frame time 3");
    expect(rule("en", "CHANGEOVER")).toBe("changeover 3");
    for (const reason of ["GRADE_RULE", "PUPILS", "OTHER_SCHOOL", "SCHOOL_DAY", "A_RULE_FROM_A_NEWER_GATEWAY"]) {
      for (const locale of ["sv", "en"] as const) expect(rule(locale, reason), `${locale} ${reason}`).not.toMatch(/[A-Z]_[A-Z]/);
    }
    expect(rule("sv", "A_RULE_FROM_A_NEWER_GATEWAY")).toBe("annan regel 3");
    expect(rule("en", "A_RULE_FROM_A_NEWER_GATEWAY")).toBe("another rule 3");
  });
});

describe("versionRestoreCheckLesson, …More and …Rules: the lines of the list", () => {
  it("puts the day and the time first, then the subject and the class", () => {
    expect(t("sv")("versionRestoreCheckLesson", { day: "Måndag", start: "09:00", end: "10:00", subject: "Matematik", group: "7A" })).toBe("Måndag 09:00–10:00: Matematik 7A");
    expect(t("en")("versionRestoreCheckLesson", { day: "Monday", start: "09:00", end: "10:00", subject: "Mathematics", group: "7A" })).toBe("Monday 09:00–10:00: Mathematics 7A");
  });

  it("says how many more there are and per rule", () => {
    expect(t("sv")("versionRestoreCheckMore", { count: 17 })).toBe("… och 17 till");
    expect(t("en")("versionRestoreCheckMore", { count: 17 })).toBe("… and 17 more");
    expect(t("sv")("versionRestoreCheckRules", { rules: "ramtid 2, lunch 1" })).toBe("Per regel: ramtid 2, lunch 1.");
    expect(t("en")("versionRestoreCheckRules", { rules: "frame time 2, lunch 1" })).toBe("By rule: frame time 2, lunch 1.");
  });
});
