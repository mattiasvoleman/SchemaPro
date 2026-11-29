import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3) says in two places what happens to a block when its card is dragged, and the two said the opposite of each other: Parallella block i grundschemat
 * said that the block is still the generator's, "so the next generation lays it again", and Lås lektioner inför omgenerering that the whole block is locked. The gateway locks it
 * (moveBlockCard: "A CARD MOVED BY HAND LOCKS ITS BLOCK", lockedLessonIds; the page says `blocks.lockedByMoveNote`), and a card put back where it stood locks nothing.
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

describe("anvandarmanual 5.3: a dragged block card locks its block", () => {
  it("says it in Parallella block i grundschemat as the page does, and does not say that the generator lays the block again", () => {
    expect(sv.timetable.blocks.lockedByMoveNote).toContain("hela blocket är låst");
    expect(MANUAL).not.toContain("blocket är fortfarande genereringens, så nästa generering lägger det igen");
    expect(MANUAL).toContain("Ett draget kort låser hela blocket, så nästa generering lägger det inte där det stod");
  });

  it("says it once, in the same way, in Lås lektioner inför omgenerering", () => {
    expect(MANUAL).not.toContain("Blocket är ändå fortfarande genereringens");
    expect(MANUAL).toContain("Det är låset som håller kortet kvar: lås upp blocket, och nästa generering lägger om det");
  });
});
