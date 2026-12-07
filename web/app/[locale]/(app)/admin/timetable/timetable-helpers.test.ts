import { describe, expect, it } from "vitest";
import { defaultView, MOST_READABLE_LANES } from "./timetable-helpers";

/*
 * The view the page shows when the reader has chosen none (E8): the overview for a school whose combined view would be cut in more lanes than can be read, on a screen wide
 * enough for it. The limit is read off the width a card gets at 1280 px (a day column of 238 px: three lanes is 79 px, and a subject can be read in that).
 */
describe("defaultView", () => {
  it("is the board for a school the combined view can show: up to three lanes", () => {
    for (const lanes of [1, 2, MOST_READABLE_LANES]) expect(defaultView(lanes, true)).toBe("board");
  });

  it("is the overview for more than three lanes", () => {
    expect(MOST_READABLE_LANES).toBe(3);
    for (const lanes of [4, 5, 10, 20]) expect(defaultView(lanes, true)).toBe("overview");
  });

  it("is the board on a screen under 768 px whatever the school: the board shows one day there", () => {
    for (const lanes of [1, 4, 20]) expect(defaultView(lanes, false)).toBe("board");
  });
});
