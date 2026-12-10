import { describe, expect, it } from "vitest";
import { isOfAge } from "./of-age";

describe("isOfAge", () => {
  it("is of age from the day on, in Stockholm and not in UTC", () => {
    // 23:30 UTC on 31 March is already 1 April in Stockholm (summer time).
    const now = new Date("2027-03-31T23:30:00.000Z");
    expect(isOfAge("2027-04-01", now)).toBe(true);
    expect(isOfAge("2027-04-02", now)).toBe(false);
    expect(isOfAge("2027-03-31", now)).toBe(true);
    expect(isOfAge("2027-04-01", new Date("2027-03-31T21:30:00.000Z"))).toBe(false);
  });

  it("is not for a pupil with no day, and takes a timestamp's date part", () => {
    expect(isOfAge(null)).toBe(false);
    expect(isOfAge(undefined)).toBe(false);
    expect(isOfAge("")).toBe(false);
    expect(isOfAge("2000-01-01T00:00:00.000Z")).toBe(true);
  });
});
