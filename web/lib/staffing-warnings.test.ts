import { createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { MessageLookup } from "@/lib/engine-message";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { STAFFING_CODES, refusalText, savedToast, staffingRefusal, warningSentences, warningText } from "./staffing-warnings";

const toasts = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

/** A next-intl-shaped lookup over the real Swedish catalogue, without ICU. */
const lookup = (catalogue: Record<string, string>): MessageLookup => {
  const t = ((key: string, values?: Record<string, string | number>) =>
    `${catalogue[key]}|${JSON.stringify(values)}`) as MessageLookup;
  t.has = (key: string) => key in catalogue;
  return t;
};

describe("staffing warnings", () => {
  it("renders a WARN finding from the engine catalogue, with its params", () => {
    const t = lookup(sv.engineMessages as Record<string, string>);
    const text = warningText(t, {
      code: "STAFF_TEACHER_NOT_QUALIFIED",
      params: { role: "TEACHER", subject: "Matematik", grades: "7–9" },
    });
    expect(text).toContain("saknar behörighet");
    expect(text).toContain('"subject":"Matematik"');
  });

  it("falls back to the code for a sentence the web does not know yet", () => {
    const t = lookup({});
    expect(warningText(t, { code: "STAFF_SOMETHING_NEW", params: {} })).toBe("STAFF_SOMETHING_NEW");
  });

  it("every code the policy writes has a Swedish sentence", () => {
    for (const code of STAFFING_CODES) {
      expect(sv.engineMessages).toHaveProperty(code);
    }
  });

  it("names the lesson a hand edit took past the teacher's day, as the gateway sends it", () => {
    // Lärarens dag. The role alone said "Läraren" for every member of a block
    // card, so the gateway sends the edited lesson's name as a distribution
    // warning does; real ICU here, so the select and the day read as Swedish.
    const t = createTranslator({ locale: "sv", messages: sv, namespace: "engineMessages" }) as unknown as MessageLookup;
    const said = (code: string, params: Record<string, string | number>) => warningText(t, { code, params });

    expect(said("TEACHER_DAY_TOO_LONG", { role: "LEAD", requirement: "Tyska för 7A", day: 2, minutes: 150, cap: 120 })).toBe(
      "Tyska för 7A: läraren undervisar nu 150 minuter på tisdagen, mer än de 120 minuter per dag som arbetstidsregeln tillåter.",
    );
    // Sammanhängande undervisning: the same warning shape for the limit on
    // teaching in a row, which the real ICU reads with the weekday and both
    // figures of the limit.
    expect(
      said("TEACHER_CONSECUTIVE_TOO_LONG", {
        role: "LEAD",
        requirement: "Tyska för 7A",
        day: 2,
        minutes: 240,
        max: 180,
        breakMinutes: 20,
      }),
    ).toBe(
      "Tyska för 7A: läraren undervisar nu 240 minuter i följd på tisdagen, mer än de 180 minuter i följd som tjänsten tillåter innan 20 minuter ledigt.",
    );
    expect(
      said("TEACHER_CONSECUTIVE_TOO_LONG", {
        role: "CO_TEACHER",
        requirement: "Franska för 7B",
        day: 5,
        minutes: 150,
        max: 120,
        breakMinutes: 15,
      }),
    ).toMatch(/^Franska för 7B: medläraren undervisar nu 150 minuter i följd på fredagen/);
    // The limit is set on the post, so a reader without HR-läs gets the verdict
    // alone: the lesson and the role, and no weekday and no figure.
    const hidden = said("TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN", { role: "LEAD", requirement: "Tyska för 7A" });
    expect(hidden).toMatch(/^Tyska för 7A: läraren undervisar nu längre i följd än tjänsten tillåter\. /);
    expect(hidden).toMatch(/HR-läs/);
    expect(hidden.replace("7A", "")).not.toMatch(/\d/);
    expect(said("TEACHER_WEEK_TOO_MANY_DAYS", { role: "CO_TEACHER", requirement: "Franska för 7B", days: 4, max: 3 })).toBe(
      "Franska för 7B: medläraren undervisar nu 4 dagar i veckan, fler än de 3 som tjänsten tillåter.",
    );
    expect(said("TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN", { role: "LEAD", requirement: "Tyska för 7A" })).toMatch(
      /^Tyska för 7A: läraren undervisar nu fler dagar i veckan än tjänsten tillåter\./,
    );
  });
});

describe("staffingRefusal", () => {
  it("reads a 409 with a STAFF_* code as the policy's refusal", () => {
    const error = new ApiError(409, "Läraren skulle få 1200 min/v…", "STAFF_TEACHER_OVER_TARGET", {
      role: "TEACHER",
      minutes: 1200,
      target: 1080,
      limit: 1188,
      tolerance: 10,
    });
    const refusal = staffingRefusal(error);
    expect(refusal).toEqual({
      code: "STAFF_TEACHER_OVER_TARGET",
      params: { role: "TEACHER", minutes: 1200, target: 1080, limit: 1188, tolerance: 10 },
      message: "Läraren skulle få 1200 min/v…",
    });
    // Without the key the gateway's own Swedish is what is shown.
    expect(refusalText(lookup({}), refusal!)).toBe("Läraren skulle få 1200 min/v…");
  });

  it("reads a period's refusal as the policy's, with the period's dates", () => {
    // A post that changes during the year is refused for the stretch it would go over in.
    const error = new ApiError(409, "Läraren skulle få 420 min/v…", "STAFF_TEACHER_OVER_TARGET_IN_PERIOD", {
      role: "TEACHER",
      minutes: 420,
      target: 300,
      limit: 330,
      tolerance: 10,
      from: "2027-01-11",
      to: "2027-06-11",
    });
    const refusal = staffingRefusal(error);
    expect(refusal?.code).toBe("STAFF_TEACHER_OVER_TARGET_IN_PERIOD");
    const text = refusalText(lookup(sv.engineMessages as Record<string, string>), refusal!);
    expect(text).toContain("från {from} till och med {to}");
    expect(text).toContain('"from":"2027-01-11"');
  });

  it("is null for every other failure", () => {
    expect(staffingRefusal(new ApiError(409, "Krock", "LESSON_CLASH"))).toBeNull();
    expect(staffingRefusal(new ApiError(403, "Nej", "STAFF_TEACHER_NOT_QUALIFIED"))).toBeNull();
    expect(staffingRefusal(new Error("network"))).toBeNull();
  });
});

describe("the hours over the ordinance's highest level, in the reader's language", () => {
  // The gateway writes `hours` and `limit` as text with the Swedish decimal comma ("602,5"); a warning (200) and a refusal (409) both
  // carry them, and both are sentences built by engineMessage. Real ICU of the real catalogues: an English reader reads 602.5.
  const english = createTranslator({ locale: "en", messages: en, namespace: "engineMessages" }) as unknown as MessageLookup;
  const swedish = createTranslator({ locale: "sv", messages: sv, namespace: "engineMessages" }) as unknown as MessageLookup;
  const params = { role: "TEACHER", hours: "602,5", limit: "600" };

  it("says a warning's hours the way the language says them", () => {
    expect(warningText(english, { code: "STAFF_TEACHER_OVER_SCOPE", params })).toContain("would get 602.5 hours");
    expect(warningText(swedish, { code: "STAFF_TEACHER_OVER_SCOPE", params })).toContain("skulle få 602,5 timmars");
  });

  it("says a refusal's hours the way the language says them", () => {
    const refusal = staffingRefusal(new ApiError(409, "Läraren skulle få 602,5 timmars undervisning", "STAFF_TEACHER_OVER_SCOPE", params))!;
    expect(refusal.params).toEqual(params);
    expect(refusalText(english, refusal)).toContain("would get 602.5 hours of teaching");
    expect(refusalText(english, refusal)).toContain("highest level of 600 hours");
    expect(refusalText(swedish, refusal)).toContain("skulle få 602,5 timmars undervisning");
  });
});

describe("savedToast", () => {
  /*
   * The vikarie and the re-teachered lesson: the gateway answers 200 with the
   * policy's WARN in `warnings`, and a plain "saved" toast threw it away — the
   * "warned, never refused" rule for a vikarie showed the rektor nothing.
   */
  beforeEach(() => {
    toasts.success.mockClear();
    toasts.warning.mockClear();
  });

  it("says saved when the policy had nothing to say", () => {
    savedToast(lookup({}), "Vikarie tillsatt", []);
    savedToast(lookup({}), "Vikarie tillsatt", undefined);
    expect(toasts.success).toHaveBeenCalledTimes(2);
    expect(toasts.warning).not.toHaveBeenCalled();
  });

  it("holds the plain saved toast as long as a warning when the save took lessons out of the calendar (g565 L-3)", () => {
    savedToast(lookup({}), "Sparat", [], undefined, 3);
    savedToast(lookup({}), "Sparat", [], undefined, 0);
    expect(toasts.success.mock.calls).toEqual([["Sparat", { duration: 12_000 }], ["Sparat"]]);
  });

  it("says saved WITH the policy's sentences when it warned, and holds the toast longer", () => {
    const t = lookup(sv.engineMessages as Record<string, string>);
    savedToast(t, "Vikarie tillsatt", [
      { code: "STAFF_TEACHER_NOT_QUALIFIED", params: { role: "SUBSTITUTE", subject: "Engelska", grades: "5" } },
    ]);
    expect(toasts.success).not.toHaveBeenCalled();
    const [title, options] = toasts.warning.mock.calls[0]!;
    expect(title).toBe("Vikarie tillsatt");
    expect(options.description).toContain('"role":"SUBSTITUTE"');
    expect(options.duration).toBeGreaterThan(4000);
  });
});

describe("the three sentences of a toast, and the explanation of a parked lesson", () => {
  const t = createTranslator({ locale: "sv", messages: sv, namespace: "engineMessages" }) as unknown as MessageLookup;
  const more = (count: number) => `och ${count} till`;
  const why = "brädet visar dess tid som ledig";
  const parked = (lesson: string, explain?: "yes" | "no", kind = "GROUP") => ({
    code: "PARKED_ROWS_MET",
    params: { kind, lesson, count: 2, date: "2026-08-17", ...(explain ? { explain } : {}) },
  });
  const other = (subject: string) => ({ code: "STAFF_TEACHER_NOT_QUALIFIED", params: { role: "LEAD", subject, grades: "5" } });
  const said = (warnings: Parameters<typeof warningSentences>[2]) => warningSentences(t, more, warnings);

  it("gives the explaining sentence the third place when three others stand before it, and counts the rest as before", () => {
    const texts = said([other("Bild"), other("Musik"), other("Slöjd"), parked("Idrott · 7A", "yes")]);
    expect(texts).toHaveLength(4);
    expect(texts[0]).toContain("Bild");
    expect(texts[1]).toContain("Musik");
    expect(texts[2]).toContain(why);
    expect(texts[3]).toBe("och 1 till");
  });

  it("does the same of four parked sentences where the one that explains comes last", () => {
    const texts = said([parked("Bild · 7A", "no"), parked("Musik · 7A", "no"), parked("Slöjd · 7A", "no"), parked("Idrott · 7A", "yes")]);
    expect(texts.slice(0, 3).map((text) => text.includes(why))).toEqual([false, false, true]);
    expect(texts[2]).toContain("Idrott · 7A");
    expect(texts[3]).toBe("och 1 till");
  });

  it("moves nothing when one of the three already explains, or when nothing is cut", () => {
    const kept = said([parked("Bild · 7A", "yes"), parked("Musik · 7A", "no"), parked("Slöjd · 7A", "no"), parked("Idrott · 7A", "yes")]);
    expect(kept[2]).toContain("Slöjd · 7A");
    const all = said([other("Bild"), parked("Idrott · 7A", "yes"), other("Musik")]);
    expect(all).toHaveLength(3);
    expect(all[2]).toContain("Musik");
  });

  it.each([
    ["the one that explains first", ["yes", "no"] as const],
    ["the one that explains last", ["no", "yes"] as const],
  ])("makes one sentence of two that differ only in the explanation, the one that explains: %s", (_case, order) => {
    const texts = said([parked("Idrott · 7A + 7B", order[0]), other("Bild"), parked("Idrott · 7A + 7B", order[1])]);
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain(why);
    expect(texts[1]).toContain("Bild");
  });

  it("reads a sentence from an older gateway, without `explain`, as one that explains", () => {
    const texts = said([other("Bild"), other("Musik"), other("Slöjd"), parked("Idrott · 7A")]);
    expect(texts[2]).toContain(why);
    expect(said([parked("Idrott · 7A"), parked("Idrott · 7A", "no")])).toHaveLength(1);
  });
});
