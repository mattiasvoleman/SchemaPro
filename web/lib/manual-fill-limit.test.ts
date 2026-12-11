import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FILL_MAX_BRICKS } from "@/lib/board-fill";

/*
 * The user manual (5.3, Lägg det som går) says how many bricks a proposal holds and why, as the gateway holds them: the number is the DTO's (src/board-fill/dto/fill.dto.ts) and the
 * page's (lib/board-fill.ts), and the reason is Ta in's one transaction and its time (applyTimeoutMs).
 */
const ROOT = join(__dirname, "..", "..");
const MANUAL = readFileSync(join(ROOT, "docs", "manual", "anvandarmanual.html"), "utf8").replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const DTO = readFileSync(join(ROOT, "src", "board-fill", "dto", "fill.dto.ts"), "utf8");
const SERVICE = readFileSync(join(ROOT, "src", "board-fill", "board-fill.service.ts"), "utf8");
const DOCS = readFileSync(join(ROOT, "docs", "schedule-editing.md"), "utf8").replace(/\s+/g, " ");

describe("anvandarmanual 5.3, Lägg det som går: the most a proposal holds", () => {
  it("says the number the gateway and the page hold, and that Ta in's time is why", () => {
    expect(DTO).toContain(`export const FILL_MAX_BRICKS = ${FILL_MAX_BRICKS};`);
    expect(MANUAL).toContain(`Ett förslag rymmer högst ${FILL_MAX_BRICKS} brickor, eftersom Ta in skriver allt i ett steg som måste hinna före sin tidsgräns`);
    // A year or the school over it goes in rounds of that many (E7c); a class or the marked bricks over it are told so.
    expect(MANUAL).toContain("och Hela skolan går då i omgångar.");
    expect(MANUAL).toContain(`årskurs i taget, den högsta först, med högst ${FILL_MAX_BRICKS} brickor i varje.`);
  });

  it("no longer says the number it had while the database was a few milliseconds away", () => {
    expect(MANUAL).not.toContain("Ett förslag rymmer högst 600");
  });

  it("says in the developer docs the same number, and the same time for each write, as the gateway holds (docs/schedule-editing.md, Ta ins tid)", () => {
    expect(DOCS).toContain(`Ett förslag rymmer högst ${FILL_MAX_BRICKS} brickor som går att lägga`);
    // The time of a write is read from the formula in the gateway (10 s and so much a write), and written with a decimal comma.
    const perWrite = Number(/Math\.max\(15_000, 10_000 \+ lessons \* ([\d_]+)\)/.exec(SERVICE)?.[1]?.replace(/_/g, "")) / 1000;
    expect(Number.isFinite(perWrite)).toBe(true);
    expect(DOCS).toContain(`Transaktionen får \`10 s + ${String(perWrite).replace(".", ",")} s\` för varje skrivning`);
    expect(DOCS).toContain(`\`FILL_MAX_BRICKS\` = ${FILL_MAX_BRICKS}`);
    expect(DOCS).toContain(`\`FILL_MAX_MOVED\` = ${DTO.match(/export const FILL_MAX_MOVED = (\d+);/)?.[1]}`);
  });

  it("tells the school, in the manual, how many database calls a lesson is, in the order of what was measured (7 to 23 a write since Väg A, g697): ten to twenty", () => {
    expect(MANUAL).toContain("tio till tjugo anrop till databasen");
  });
});
