import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Möjliga tider) says what stands under the week while a lesson is in hand: the list of the best times (PossibleList in components/schedule/possible-layer.tsx,
 * drawn when the board is not narrow), one row for each time with a button that lays the lesson there, a clock to type, and the button that lays it where the marker stands. The
 * words are the page's own, and are looked for in the section itself, so that words that stand elsewhere in the manual do not hold them up.
 */
const RAW = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8");
const flat = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const from = RAW.indexOf("<h4>Möjliga tider: var en lektion kan stå</h4>");
const to = RAW.indexOf("<h4>Lägg ändå: en lektion som står mot ramtiden eller lunchen med flit</h4>");
const SECTION = flat(RAW.slice(from, to));

describe("anvandarmanual 5.3, Möjliga tider: the list under the week", () => {
  it("has the section to look in", () => {
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
  });

  it("names the list, its button, the clock to type and the two buttons beside it, in the page's own words", () => {
    const { list } = sv.boardPossible;
    expect(SECTION).toContain(list.title.replace("{lesson}", "Matte 7A"));
    for (const word of [list.lay, list.typeLabel, list.typeGo, list.layAtMarker]) expect(SECTION).toContain(word);
  });
});
