import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contactOf, contactProblems, dialled, SCHOOL_PHONE } from "./school-contact";

describe("the school's contact details, held to the gateway", () => {
  it("has the gateway's rule for a number", () => {
    const dto = readFileSync(join(__dirname, "../../src/school-contact/dto/school-contact.dto.ts"), "utf8");
    expect(dto).toContain(`export const SCHOOL_PHONE = ${SCHOOL_PHONE};`);
  });

  it("takes an empty form, and names each field that is wrong", () => {
    expect(contactProblems({ absencePhone: "", phone: " ", email: "" })).toEqual([]);
    expect(contactOf({ absencePhone: " ", phone: " 08-123 45 67 ", email: "" })).toEqual({ absencePhone: null, phone: "08-123 45 67", email: null });
    expect(contactProblems({ absencePhone: "1234", phone: "08-123 45 67 x", email: "a@b" })).toEqual(["absencePhone", "phone", "email"]);
  });

  it.each([
    ["08-123 45 67", "081234567"],
    ["+46 (0)8 123 45 67", "+4681234567"],
    ["+46 8-123 45 67", "+4681234567"],
    ["(08) 123 45 67", "081234567"],
    ["(0)8-123 45 67", "081234567"],
    ["(+46) 8-123 45 67", "+4681234567"],
    ["+46 (08) 123 45 67", "+4681234567"],
    ["0046 (0)8 123 45 67", "004681234567"],
  ])("dials %s as %s", (written, number) => expect(dialled(written)).toBe(number));
});
