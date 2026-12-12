import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { calendarSaid } from "./calendar-said";

/*
 * What Sätt tillbaka says of the published calendar, in the real catalogs and in every combination of what moved and what was removed. The page's tests echo the keys, so a
 * run-on sentence ("... flyttades med 2 kalenderlektioner togs bort") or a missing mark between the title and the removal read right in them and wrong to a school (g565).
 */
const svT = createTranslator({ locale: "sv", messages: sv, namespace: "timetable" });
const enT = createTranslator({ locale: "en", messages: en, namespace: "timetable" });
const SV = "Slöjd · 5.1 · K. Ek tillbaka i schemat";
const EN = "Crafts · 5.1 · K. Ek back on the grid";
const SV_ADVICE = "publicera igen för att lägga tillbaka lektioner som ryms, utom en dag där lektionen redan finns i kalendern.";
const EN_ADVICE = "publish again to restore any the window still covers, except a day the lesson is already in the calendar.";

describe("calendarSaid, in Swedish", () => {
  const say = (moved?: number | null, removed?: number | null) => calendarSaid(svT as never, SV, { propagatedLessons: moved, removedCalendarLessons: removed });

  it("says nothing of the calendar when nothing moved and nothing was removed, or when the answer has no counts", () => {
    expect(say(0, 0)).toBe(SV);
    expect(say(0, undefined)).toBe(SV);
    expect(say(undefined, undefined)).toBe(SV);
    expect(say(null, null)).toBe(SV);
  });

  it("says what moved along after a dash, in the singular for one and the plural from two", () => {
    expect(say(1, 0)).toBe(`${SV} — 1 kalenderlektion flyttades med`);
    expect(say(2, 0)).toBe(`${SV} — 2 kalenderlektioner flyttades med`);
    expect(say(14, null)).toBe(`${SV} — 14 kalenderlektioner flyttades med`);
  });

  it("says what was removed as a sentence of its own, with a mark between it and the title when nothing moved", () => {
    expect(say(0, 1)).toBe(`${SV}. 1 kalenderlektion togs bort — ${SV_ADVICE}`);
    expect(say(undefined, 3)).toBe(`${SV}. 3 kalenderlektioner togs bort — ${SV_ADVICE}`);
  });

  it("says both as two sentences, the moved ones first, and never runs them together", () => {
    expect(say(1, 1)).toBe(`${SV} — 1 kalenderlektion flyttades med. 1 kalenderlektion togs bort — ${SV_ADVICE}`);
    expect(say(3, 2)).toBe(`${SV} — 3 kalenderlektioner flyttades med. 2 kalenderlektioner togs bort — ${SV_ADVICE}`);
    expect(say(1, 5)).toBe(`${SV} — 1 kalenderlektion flyttades med. 5 kalenderlektioner togs bort — ${SV_ADVICE}`);
  });
});

describe("calendarSaid, in English", () => {
  const say = (moved?: number | null, removed?: number | null) => calendarSaid(enT as never, EN, { propagatedLessons: moved, removedCalendarLessons: removed });

  it("says nothing of the calendar when nothing moved and nothing was removed, or when the answer has no counts", () => {
    expect(say(0, 0)).toBe(EN);
    expect(say(undefined, undefined)).toBe(EN);
    expect(say(null, null)).toBe(EN);
  });

  it("says what moved along after a dash, in the singular for one and the plural from two", () => {
    expect(say(1, 0)).toBe(`${EN} — 1 calendar lesson moved along`);
    expect(say(2, 0)).toBe(`${EN} — 2 calendar lessons moved along`);
  });

  it("says what was removed as a sentence of its own, and both as two sentences", () => {
    expect(say(0, 1)).toBe(`${EN}. 1 calendar lesson was removed — ${EN_ADVICE}`);
    expect(say(0, 4)).toBe(`${EN}. 4 calendar lessons were removed — ${EN_ADVICE}`);
    expect(say(1, 1)).toBe(`${EN} — 1 calendar lesson moved along. 1 calendar lesson was removed — ${EN_ADVICE}`);
    expect(say(3, 2)).toBe(`${EN} — 3 calendar lessons moved along. 2 calendar lessons were removed — ${EN_ADVICE}`);
  });
});

describe("calendarSaid, the lessons whose participants changed (g561)", () => {
  const sayV = (audience?: number | null, moved = 0, removed = 0) => calendarSaid(svT as never, SV, { propagatedLessons: moved, removedCalendarLessons: removed, audienceLessons: audience });
  const sayE = (audience?: number | null, moved = 0, removed = 0) => calendarSaid(enT as never, EN, { propagatedLessons: moved, removedCalendarLessons: removed, audienceLessons: audience });

  it("says nothing when none changed, or the answer has no count (an older gateway)", () => {
    expect(sayV(0)).toBe(SV);
    expect(sayV(undefined)).toBe(SV);
    expect(sayV(null)).toBe(SV);
  });

  it("is a sentence of its own after the moved ones and before the removed ones, in both languages", () => {
    expect(sayV(1)).toBe(`${SV}. 1 lektion fick nya deltagare`);
    expect(sayV(3, 2)).toBe(`${SV} — 2 kalenderlektioner flyttades med. 3 lektioner fick nya deltagare`);
    expect(sayV(3, 2, 1)).toBe(`${SV} — 2 kalenderlektioner flyttades med. 3 lektioner fick nya deltagare. 1 kalenderlektion togs bort — ${SV_ADVICE}`);
    expect(sayE(1)).toBe(`${EN}. 1 lesson got new participants`);
    expect(sayE(2, 1, 1)).toBe(`${EN} — 1 calendar lesson moved along. 2 lessons got new participants. 1 calendar lesson was removed — ${EN_ADVICE}`);
  });
});

describe("calendarSaid, what the removed rows carried (Direkt says it, as the publication does)", () => {
  const sayV = (removed: number, carried?: number | null, moved = 0) =>
    calendarSaid(svT as never, SV, { propagatedLessons: moved, removedCalendarLessons: removed, removedWithDayWork: carried });
  const sayE = (removed: number, carried?: number | null, moved = 0) =>
    calendarSaid(enT as never, EN, { propagatedLessons: moved, removedCalendarLessons: removed, removedWithDayWork: carried });

  it("adds a sentence after the removal when some of the rows carried a vikarie, a note or the like, in the singular for one and the plural from two", () => {
    expect(sayV(1, 1)).toBe(`${SV}. 1 kalenderlektion togs bort — ${SV_ADVICE} Den bar en vikarie, en anteckning eller annat som lagts på dagen, och det är borta.`);
    expect(sayV(5, 3, 2)).toBe(
      `${SV} — 2 kalenderlektioner flyttades med. 5 kalenderlektioner togs bort — ${SV_ADVICE} 3 av dem bar en vikarie, en anteckning eller annat som lagts på dagen, och det är borta.`,
    );
    expect(sayE(1, 1)).toBe(`${EN}. 1 calendar lesson was removed — ${EN_ADVICE} It carried a substitute, a note or something else put on that day, and that is gone.`);
    expect(sayE(4, 2)).toBe(`${EN}. 4 calendar lessons were removed — ${EN_ADVICE} 2 of them carried a substitute, a note or something else put on that day, and that is gone.`);
  });

  it("says how many OF THEM carried something when more rows were removed than carried: not 'Den bar' about a lesson the sentence has not named", () => {
    expect(sayV(5, 1)).toBe(`${SV}. 5 kalenderlektioner togs bort — ${SV_ADVICE} 1 av dem bar en vikarie, en anteckning eller annat som lagts på dagen, och det är borta.`);
    expect(sayE(5, 1)).toBe(`${EN}. 5 calendar lessons were removed — ${EN_ADVICE} 1 of them carried a substitute, a note or something else put on that day, and that is gone.`);
    // The swap dialog's own sentence, from the real catalogue.
    const svSwaps = createTranslator({ locale: "sv", messages: sv, namespace: "swaps" });
    const enSwaps = createTranslator({ locale: "en", messages: en, namespace: "swaps" });
    expect(svSwaps("calendarRemovedCarried", { count: 1, removed: 1 })).toBe("Den bar en vikarie, en anteckning eller annat som lagts på dagen, och det är borta.");
    expect(svSwaps("calendarRemovedCarried", { count: 1, removed: 4 })).toBe("1 av dem bar en vikarie, en anteckning eller annat som lagts på dagen, och det är borta.");
    expect(svSwaps("calendarRemovedCarried", { count: 3, removed: 4 })).toBe("3 av dem bar en vikarie, en anteckning eller annat som lagts på dagen, och det är borta.");
    expect(enSwaps("calendarRemovedCarried", { count: 1, removed: 4 })).toBe("1 of them carried a substitute, a note or something else put on that day, and that is gone.");
  });

  it("says nothing more when none carried anything, when the count is missing or null (an older gateway), or when nothing was removed", () => {
    for (const carried of [0, undefined, null]) {
      expect(sayV(2, carried)).toBe(`${SV}. 2 kalenderlektioner togs bort — ${SV_ADVICE}`);
      expect(sayE(2, carried)).toBe(`${EN}. 2 calendar lessons were removed — ${EN_ADVICE}`);
    }
    expect(sayV(0, 3)).toBe(SV);
    expect(sayE(0, 3)).toBe(EN);
  });
});

