import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MENU_KEPT_DAYS, MENU_LINES_MAX, MENU_READ_DAYS_MAX, MENU_SAVE_DAYS_MAX, MENU_TEXT_MAX, menuTextOf, menuTextProblem } from "./school-menu";

const gateway = (file: string): string => readFileSync(join(__dirname, "../../src/school-menu", file), "utf8");
const own = readFileSync(join(__dirname, "school-menu.ts"), "utf8");

describe("the school's menu, held to the gateway", () => {
  it("has the gateway's limits and its route", () => {
    const text = gateway("menu-text.ts");
    const dto = gateway("dto/school-menu.dto.ts");
    expect(text).toContain(`export const MENU_TEXT_MAX = ${MENU_TEXT_MAX};`);
    expect(text).toContain(`export const MENU_LINES_MAX = ${MENU_LINES_MAX};`);
    expect(dto).toContain(`export const MENU_SAVE_DAYS_MAX = ${MENU_SAVE_DAYS_MAX};`);
    expect(dto).toContain(`export const MENU_READ_DAYS_MAX = ${MENU_READ_DAYS_MAX};`);
    expect(gateway("school-menu.controller.ts")).toContain("@Controller('api/v1/menu')");
    expect(gateway("school-menu.service.ts")).toContain(`export const MENU_KEPT_DAYS = ${MENU_KEPT_DAYS};`);
  });

  it("reads a text by the gateway's two rules: where a line ends, and what there is to read on it", () => {
    const text = gateway("menu-text.ts");
    for (const rule of ["/\\r\\n|[\\n\\r\\v\\f\\u0085\\u2028\\u2029]/", "/[\\p{L}\\p{N}\\p{P}\\p{S}]/u"]) {
      expect(text).toContain(rule);
      expect(own).toContain(rule);
    }
  });

  it("keeps a dish to a line, and nothing of a line with nothing to read", () => {
    expect(menuTextOf("  Fisk\tmed ris \r\n\r\n \u200b \u2028Bröd")).toBe("Fisk med ris\nBröd");
    expect(menuTextOf(" \n\t")).toBeNull();
  });

  it("says which limit a text passes, counting characters as the database does", () => {
    expect(menuTextProblem("🐟".repeat(MENU_TEXT_MAX))).toBeNull();
    expect(menuTextProblem("🐟".repeat(MENU_TEXT_MAX + 1))).toBe("long");
    expect(menuTextProblem(Array(MENU_LINES_MAX).fill("a").join("\n\n"))).toBeNull();
    expect(menuTextProblem(Array(MENU_LINES_MAX + 1).fill("a").join("\n"))).toBe("lines");
    expect(menuTextProblem("a\u0000b")).toBe("control");
  });
});
