import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3) says three things about editing one lesson by hand that the page itself says in its own words, and the words are held here so that the page and the text
 * cannot part without a test noticing:
 *
 *   - Möjliga tider (E3): what the board paints for a lesson in hand, the section of Justera lektion that lists the best times, and the room chooser beside the field Sal;
 *   - a move by hand locks the lesson (E4, beslut 2): the sentence after Spara and the line under the lock switch, for a lesson and for a block's card;
 *   - Lägg ändå (E1b): the question, the buttons, how long an exemption lasts and where it is counted.
 *
 * Each sentence is read off web/messages/sv.json; a sentence with a plural or a select in it is resolved here by hand for the case the manual quotes.
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

const quoted = (sentence: string) => expect(MANUAL).toContain(sentence);

describe("anvandarmanual 5.3: Möjliga tider", () => {
  it("names each answer the board paints in the board's own words", () => {
    const words = sv.boardPossible;
    for (const word of [words.free, words.change, words.closed.FRAME, words.closed.LUNCH, words.closed.GRADE_RULE, words.closed.OTHER_SCHOOL, words.closed.AVAILABILITY, words.closed.CHANGEOVER]) quoted(word);
    quoted(words.inTheWay.replace("{subject} {className}", "Matte 7A"));
  });

  it("names the section of Justera lektion, what a time does to the week, and the room chooser's answers", () => {
    const { dialog, list, rooms } = sv.boardPossible;
    quoted(dialog.title);
    quoted(rooms.title);
    quoted(list.plain);
    for (const word of [list.words.pupilsBetter, list.words.dayWorse, list.words.roomChanged]) quoted(word);
    quoted(rooms.free.replace("{rank}", "1"));
    for (const word of [rooms.tooSmall, rooms.wrongType, rooms.outsideYears, rooms.lockedOut]) quoted(word);
  });

  it("says that the numbers 1 to 9 move the marker, as the key help of the board does", () => {
    expect(sv.boardKeys.keys.numbers.keys).toBe("1 till 9, med en lektion uppe");
    quoted("flyttar tangenterna 1 till 9 markören till förslaget med det numret");
  });
});

describe("anvandarmanual 5.3: a move by hand locks the lesson", () => {
  it("quotes the sentence after Spara and its button for a lesson, and for a block's card", () => {
    quoted(sv.timetable.lockedByMove.note.replace("{count, plural, one {lektionen} other {lektionerna}}", "lektionen"));
    quoted(sv.timetable.lockedByMove.unlock);
    quoted(sv.timetable.blocks.lockedByMoveNote.split(" (")[0]);
  });

  it("quotes the two answers under the lock switch, and does not say that a dragged card leaves its block to the generator", () => {
    quoted("Låst för motorn");
    quoted("Fri för motorn");
    expect(sv.timetable.motor.kept.LOCKED.startsWith("Låst för motorn")).toBe(true);
    expect(sv.timetable.motor.free.FREE.startsWith("Fri för motorn")).toBe(true);
    expect(MANUAL).not.toContain("flyttas alla dess lektioner i den tiden, och blocket är fortfarande genereringens.");
  });
});

describe("anvandarmanual 5.3: Lägg ändå", () => {
  it("quotes the question and the three buttons of the dialog", () => {
    quoted(sv.timetable.exemptQuestion);
    quoted(sv.timetable.exemptYes);
    quoted(sv.timetable.exemptTakeBack);
    quoted(sv.timetable.exemptGiven.split(":")[0] + ": " + sv.timetable.exemptRuleFRAME);
    quoted(sv.timetable.lockHintExempt);
  });

  it("quotes how an exemption ends, where it is counted and that publishing only says how many there are", () => {
    const ended = "undantaget gällde den tid lektionen hade och slutade när tiden, låset eller parkeringen ändrades. Svara Lägg ändå igen om den ska stå där.";
    expect(sv.engineMessages.EXEMPTION_ENDED).toContain(ended);
    quoted(ended);
    quoted(sv.timetable.conflictListExemptionsBody.split(". ")[0]);
    quoted(sv.timetable.exemptMark);
    quoted(sv.timetable.exemptionCount.replace("{count, plural, =1 {1 undantag} other {# undantag}}", "1 undantag"));
    const standing = "utanför ramtiden eller över klassens lunch med flit";
    quoted(`lektioner står ${standing}`);
    expect(sv.publishing.gates.PUB_EXEMPTIONS).toContain(`other {# lektioner står}} ${standing}`);
  });
});
