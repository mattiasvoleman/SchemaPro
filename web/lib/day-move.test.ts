import { describe, expect, it } from "vitest";
import { dayChoices, endAfter, isClock } from "./day-move";

describe("isClock", () => {
  it("takes a whole time of the day only", () => {
    expect([isClock("00:00"), isClock("23:59"), isClock("24:00"), isClock("9:00"), isClock("")]).toEqual([true, true, false, false, false]);
  });
});

describe("endAfter", () => {
  it("keeps the length, and never runs past the day", () => {
    expect(endAfter("13:10", { startTime: "10:00", endTime: "11:05" })).toBe("14:15");
    expect(endAfter("23:30", { startTime: "10:00", endTime: "11:00" })).toBe("23:59");
  });
});

describe("dayChoices", () => {
  it("is Monday to Friday of the week, from any day of it", () => {
    const week = ["2027-03-22", "2027-03-23", "2027-03-24", "2027-03-25", "2027-03-26"];
    expect(dayChoices("2027-03-22")).toEqual(week);
    expect(dayChoices("2027-03-26")).toEqual(week);
    expect(dayChoices("2027-03-28")).toEqual(week);
  });

  it("adds the day the lesson stood on when it is another week's, in its place", () => {
    expect(dayChoices("2027-03-23", "2027-03-30").at(-1)).toBe("2027-03-30");
    expect(dayChoices("2027-03-23", "2027-03-19")[0]).toBe("2027-03-19");
    expect(dayChoices("2027-03-23", "2027-03-24")).toHaveLength(5);
  });
});
