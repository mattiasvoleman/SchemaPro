import { describe, expect, it } from "vitest";
import { defaultView, MOST_READABLE_LANES, MOST_READABLE_LANES_MEDIUM, screenWidthOf } from "./timetable-helpers";

/*
 * The view the page shows when the reader has chosen none (E8): the overview for a school whose combined view would be cut in more lanes than can be read on this screen. The
 * limit is read off the width a card gets (e2e/timetable-overview-measure): a day column is 180 px at 1280 px and 133 px at 768 px, so three lanes are 54 px and 38 px.
 * Three are read from 1024 px, two between 768 and 1023 px, and under 768 px the board shows one day and is the default whatever the school.
 */
describe("screenWidthOf", () => {
  const at = (width: number) => screenWidthOf((px) => width >= px);

  it("is narrow under 768 px, medium from 768 to 1023 px and wide from 1024 px", () => {
    expect([320, 375, 767].map(at)).toEqual(["narrow", "narrow", "narrow"]);
    expect([768, 900, 1023].map(at)).toEqual(["medium", "medium", "medium"]);
    expect([1024, 1280, 1920].map(at)).toEqual(["wide", "wide", "wide"]);
  });
});

describe("defaultView", () => {
  it("states the two limits it was measured to", () => {
    expect(MOST_READABLE_LANES).toBe(3);
    expect(MOST_READABLE_LANES_MEDIUM).toBe(2);
  });

  it("from 1024 px: the board up to three lanes, the overview for more", () => {
    for (const lanes of [1, 2, MOST_READABLE_LANES]) expect(defaultView(lanes, "wide")).toBe("board");
    for (const lanes of [4, 5, 10, 20]) expect(defaultView(lanes, "wide")).toBe("overview");
  });

  it("from 768 to 1023 px: the board up to two lanes, the overview for more (three lanes are 38 px there)", () => {
    for (const lanes of [1, MOST_READABLE_LANES_MEDIUM]) expect(defaultView(lanes, "medium")).toBe("board");
    for (const lanes of [3, 4, 5, 20]) expect(defaultView(lanes, "medium")).toBe("overview");
  });

  it("under 768 px: the board whatever the school, since the board shows one day there", () => {
    for (const lanes of [1, 3, 4, 20]) expect(defaultView(lanes, "narrow")).toBe("board");
  });

  it("is the same school on both sides of 1024 px with three lanes: the board on a wide screen, the overview on a medium one", () => {
    expect(defaultView(3, "wide")).toBe("board");
    expect(defaultView(3, "medium")).toBe("overview");
  });
});
