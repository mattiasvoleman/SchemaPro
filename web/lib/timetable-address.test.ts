import { describe, expect, it } from "vitest";
import { addressSearch, NO_ADDRESS, readAddress, type TimetableAddress } from "./timetable-address";

/*
 * What the grundschema page shows, as an address (E8 PR 3): read tolerantly, written without what is the page's own default, and without touching any parameter that is not its own.
 */
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const full: TimetableAddress = { view: "overview", per: "teacher", groups: [A, B], teachers: [C], rooms: [B], beside: A, colour: "room" };

describe("readAddress", () => {
  it("reads nothing from an address that says nothing: no view, which leaves the opening view to the page's rule", () => {
    expect(readAddress("")).toEqual(NO_ADDRESS);
    expect(readAddress("?year=y1&start=y0")).toEqual(NO_ADDRESS);
    expect(NO_ADDRESS.view).toBeNull();
  });

  it("reads each parameter", () => {
    expect(readAddress(`?view=overview&per=teacher&group=${A},${B}&teacher=${C}&room=${B}&beside=${A}&color=room`)).toEqual(full);
    expect(readAddress("?view=resources").view).toBe("resources");
    expect(readAddress("?view=board").view).toBe("board");
  });

  it("takes a value it does not know as not there: a renamed view, text, a colour that is no mode", () => {
    expect(readAddress("?view=grid&per=planet&color=blue")).toEqual(NO_ADDRESS);
    expect(readAddress("?view=&per=&color=&group=&beside=")).toEqual(NO_ADDRESS);
  });

  it("carries only ids into the page: nothing else, however it is written", () => {
    const hostile = readAddress(`?group=${A},<script>,../x,,${B}&beside=<img src=x>&teacher=a b`);
    expect(hostile.groups).toEqual([A, B]);
    expect(hostile.beside).toBeNull();
    expect(hostile.teachers).toEqual([]);
  });

  it("keeps an id once, and cuts a list that is longer than a school has", () => {
    expect(readAddress(`?group=${A},${A},${B},${A}`).groups).toEqual([A, B]);
    const many = Array.from({ length: 500 }, (_, index) => `g${index}`).join(",");
    expect(readAddress(`?group=${many}`).groups).toHaveLength(300);
  });
});

describe("addressSearch", () => {
  it("writes no more of a list than the address reads back, so that what the page writes is what it reads (g653 F9)", () => {
    const ids = Array.from({ length: 430 }, (_, index) => `g${index}`);
    const written = addressSearch("", { ...NO_ADDRESS, groups: ids, teachers: ids, rooms: ids });
    const back = readAddress(written);
    for (const list of [back.groups, back.teachers, back.rooms]) expect(list).toEqual(ids.slice(0, 300));
    expect(written.split("group=")[1]!.split("&")[0]!.split(",")).toHaveLength(300);
    // A list that fits is written whole.
    expect(addressSearch("", { ...NO_ADDRESS, groups: ids.slice(0, 3) })).toBe("?group=g0,g1,g2");
  });

  it("writes each parameter, with commas that read as commas", () => {
    expect(addressSearch("", full)).toBe(`?view=overview&per=teacher&group=${A},${B}&teacher=${C}&room=${B}&beside=${A}&color=room`);
  });

  it("leaves out what is the page's own default, and writes nothing for an address that says nothing", () => {
    expect(addressSearch("", NO_ADDRESS)).toBe("");
    expect(addressSearch("", { ...NO_ADDRESS, view: "board" })).toBe("?view=board");
    expect(addressSearch(`?view=overview&per=room&group=${A}&beside=${A}&color=teacher`, NO_ADDRESS)).toBe("");
  });

  it("keeps every parameter that is not its own, in the order it stood, and the planning year with it", () => {
    expect(addressSearch("?year=y1&start=y0&view=board", { ...NO_ADDRESS, view: "overview" })).toBe("?year=y1&start=y0&view=overview");
    expect(addressSearch("?year=y1&start=y0&view=board", NO_ADDRESS)).toBe("?year=y1&start=y0");
  });

  it("reads back what it wrote", () => {
    expect(readAddress(addressSearch("?year=y1", full))).toEqual(full);
    expect(readAddress(addressSearch("", { ...NO_ADDRESS, view: "resources", per: "room", rooms: [A] }))).toEqual({ ...NO_ADDRESS, view: "resources", per: "room", rooms: [A] });
  });
});
