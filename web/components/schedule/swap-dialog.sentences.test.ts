import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import english from "@/messages/en.json";
import swedish from "@/messages/sv.json";

/*
 * The sentences the swap dialog says of the calendar rows a swap takes (E9, g646), in the real catalogues: the dialog's own tests print keys. A row a swap takes out of the calendar
 * carries a vikarie, a note or a lesson log only if somebody put one there, so neither the preview shown before the swap is applied nor the sentence after Ångra may promise it for
 * each row, and the sentence about what is said after the swap is applied (the count and how many of them carried something) says "Den" only of the one row there was.
 */
const swaps = (locale: "sv" | "en") => createTranslator({ locale, messages: locale === "sv" ? swedish : english, namespace: "swaps" });

describe("the swap dialog's sentences about the rows a swap takes", () => {
  it.each([
    ["sv", 1, "Tar bort 1 publicerad lektion ur kalendern: de skulle hamna före nu, utanför lektionens veckor eller en dag där lektionen redan finns i kalendern. Bär den en vikarie, en anteckning eller annat som lagts på dagen, försvinner det med raden, och Ångra lägger inte tillbaka det."],
    ["sv", 3, "Tar bort 3 publicerade lektioner ur kalendern: de skulle hamna före nu, utanför lektionens veckor eller en dag där lektionen redan finns i kalendern. Bär någon av dem en vikarie, en anteckning eller annat som lagts på dagen, försvinner det med raden, och Ångra lägger inte tillbaka det."],
    ["en", 1, "Removes 1 published lesson from the calendar: they would land before now, outside the lesson's weeks or on a day the lesson is already in the calendar. If it carries a substitute, a note or something else put on that day, that goes with the row, and Undo does not put it back."],
    ["en", 3, "Removes 3 published lessons from the calendar: they would land before now, outside the lesson's weeks or on a day the lesson is already in the calendar. If any of them carries a substitute, a note or something else put on that day, that goes with the row, and Undo does not put it back."],
  ] as const)("%s: the preview of %i removed lessons says what goes only of a row that carries something", (locale, count, said) => {
    expect(swaps(locale)("removesCalendar", { count })).toBe(said);
  });

  it.each([
    ["sv", 1, "1 kalenderlektion som togs bort kommer inte tillbaka av sig själv. Publicera igen så skapas en ny, men utan det som lagts på den gamla raden (en vikarie, en anteckning, en lektionslogg med läxa), och ingen alls en dag där lektionen redan finns i kalendern."],
    ["sv", 2, "2 kalenderlektioner som togs bort kommer inte tillbaka av sig själva. Publicera igen så skapas nya, men utan det som lagts på de gamla raderna (en vikarie, en anteckning, en lektionslogg med läxa), och inga alls en dag där lektionen redan finns i kalendern."],
    ["en", 1, "1 calendar lesson that was removed does not come back by itself. Publish again to create a new one, without what was put on the old row (a substitute, a note, a lesson log with homework), and none at all on a day the lesson is already in the calendar."],
    ["en", 2, "2 calendar lessons that were removed do not come back by themselves. Publish again to create new ones, without what was put on the old rows (a substitute, a note, a lesson log with homework), and none at all on a day the lesson is already in the calendar."],
  ] as const)("%s: after Ångra the %i lessons that are not back are said without promising what they carried", (locale, count, said) => {
    expect(swaps(locale)("undoneNotRestored", { count })).toBe(said);
  });

  it.each([
    ["sv", 1, 1, "Den bar en vikarie, en anteckning eller annat som lagts på dagen, och det är borta."],
    ["sv", 1, 4, "1 av dem bar en vikarie, en anteckning eller annat som lagts på dagen, och det är borta."],
    ["sv", 4, 4, "4 av dem bar en vikarie, en anteckning eller annat som lagts på dagen, och det är borta."],
    ["en", 1, 1, "It carried a substitute, a note or something else put on that day, and that is gone."],
    ["en", 1, 4, "1 of them carried a substitute, a note or something else put on that day, and that is gone."],
    ["en", 4, 4, "4 of them carried a substitute, a note or something else put on that day, and that is gone."],
  ] as const)("%s: %i of %i removed rows carried something, and the sentence says which one 'it' is", (locale, count, removed, said) => {
    expect(swaps(locale)("calendarRemovedCarried", { count, removed })).toBe(said);
  });
});
