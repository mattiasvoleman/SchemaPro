import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * The user manual (5.3, Annan ledig sal) says when Gör plats gives a lesson another room. The gateway offers it for a unit of ONE lesson (swap-rooms.ts, `unit.members.length
 * !== 1`) when its own room is what makes the landing worse: another lesson stands in it, or a weekly row shuts it, or another school has it on loan; swap-rooms.spec.ts "is
 * offered when the own room is shut by a weekly row or lent to another school". What shuts the stretch whatever the room is what concerns the teacher or the class. The rooms
 * are put in an order (roomsByFit: the own kind of room first, then the smallest that is big enough, then the own building), not filtered by it.
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

describe("anvandarmanual 5.3: Annan ledig sal", () => {
  it("says that the own room can be the whole trouble: held by a lesson, unavailable then, or lent", () => {
    expect(MANUAL).toContain("en annan lektion står i den, den är otillgänglig då (4.4) eller den är utlånad till en annan skola");
    expect(MANUAL).not.toContain("Det som stänger en tid oavsett sal är ramtiden, klassens lunch, en regel för årskursen, en annan skolas tid eller en otillgänglighet");
  });

  it("says that a lesson that moves with others keeps its room, and that the choice among the rooms that fit is an order", () => {
    expect(MANUAL).toContain("en lektion som ligger parallellt med andra behåller sin sal");
    expect(MANUAL).toContain("Bland dem kommer först salar av samma slag som den egna");
  });
});
