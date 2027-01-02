import { describe, expect, it } from "vitest";
import { callable } from "./call-home";

/* mobile/src/services/callHome.test.ts has the same cases. */
const CASES: ReadonlyArray<readonly [string, string | null]> = [
  ["070-123 45 67", "0701234567"],
  ["070.123.45.67", "0701234567"],
  ["+46 (0)70-123 45 67", "+46701234567"],
  ["(+46) 70 123 45 67", "+46701234567"],
  ["(08) 123 45", "0812345"],
  ["070-123 45 67 ankn. 12", "0701234567"],
  ["070-123 45 67, 073-111 22 33", "0701234567"],
  ["mamma 070-123 45 67 efter 17", "0701234567"],
  ["(mormor) 070-123 45 67", "0701234567"],
  ["12345", "12345"],
  ["123456789012345", "123456789012345"],
  ["1234567890123456", null],
  ["1234", null],
  ["2 barn hemma", null],
  ["070/123 45 67", null],
  ["saknas", null],
  ["", null],
];

describe("callable, what a person's number dials", () => {
  it.each(CASES)("%j dials %j", (text, dials) => {
    expect(callable(text)).toBe(dials);
  });
});
