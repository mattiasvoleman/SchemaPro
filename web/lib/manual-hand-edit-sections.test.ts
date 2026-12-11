import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * manual-hand-edit.test.ts looks for the page's words anywhere in the manual, and several of them stand elsewhere in it too (Ramtid, Lunch, i en annan sal, för liten, Lås upp,
 * Undantag): taken out of the new text they were still found, and the test stayed green. Here they are looked for in the section that is about them. The two lines of the room
 * chooser that the manual quotes with an example (upptagen av …, stängd: …) had no test at all.
 */
const RAW = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8");
const flat = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const between = (start: string, end: string): string => {
  const from = RAW.indexOf(`<h4>${start}</h4>`);
  const to = RAW.indexOf(`<h4>${end}</h4>`, from);
  expect(from, start).toBeGreaterThan(0);
  expect(to, end).toBeGreaterThan(from);
  return flat(RAW.slice(from, to));
};

describe("anvandarmanual 5.3: the page's words stand in the section that is about them", () => {
  const times = between("Möjliga tider: var en lektion kan stå", "Lägg ändå: en lektion som står mot ramtiden eller lunchen med flit");
  const exemption = between("Lägg ändå: en lektion som står mot ramtiden eller lunchen med flit", "Parallella block i grundschemat");
  const lock = between("Lås lektioner inför omgenerering", "Byten och bytkedjor");

  it("Möjliga tider: the five closing words, the room that changes, the rooms that do not fit, and the busy and the shut room", () => {
    const { closed, list, rooms } = sv.boardPossible;
    for (const word of [closed.FRAME, closed.LUNCH, closed.GRADE_RULE, closed.OTHER_SCHOOL, closed.AVAILABILITY, closed.CHANGEOVER, list.words.roomChanged, rooms.tooSmall, rooms.wrongType, rooms.outsideYears, rooms.lockedOut]) expect(times).toContain(word);
    expect(rooms.busy.startsWith("upptagen av ")).toBe(true);
    expect(times).toContain("upptagen av Matte 7B tisdag 09:00–10:00");
    expect(rooms.closed.startsWith("stängd: ")).toBe(true);
    expect(times).toContain("stängd: …");
  });

  it("Lägg ändå: the mark on the card and the heading of the list", () => {
    expect(exemption).toContain(sv.timetable.exemptMark);
    expect(exemption).toContain(sv.timetable.conflictListExemptionsTitle);
  });

  it("Lås lektioner inför omgenerering: the button that takes the lock off again", () => {
    expect(lock).toContain(sv.timetable.lockedByMove.unlock);
    expect(lock).toContain(sv.timetable.blocks.lockedByMoveUnlock);
  });
});
