import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Lägg det som går) says in which room a brick is laid. The fill lays it utan sal only when the school has no room at all that the generator's
 * rule allows for it (roomAt in src/board-fill/fill-plan.ts: `allowed.length === 0`; fill-plan.spec.ts "is none when the school has no room the rule allows, and the
 * brick is laid all the same"). When rooms there are and every one is taken or shut at a time, that time is not used, and a brick that has no other is left over as NO_ROOM
 * (fill-plan.spec.ts "is left as NO_ROOM when the teacher and the class are free and every room the rule allows is taken at every such start"), which the table of the manual says.
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

describe("anvandarmanual 5.3, Lägg det som går: the room", () => {
  it("lays a brick utan sal only when the school has no room at all that fits it", () => {
    expect(MANUAL).not.toContain("Finns ingen sådan sal läggs lektionen utan sal");
    expect(MANUAL).toContain("Bara när skolan inte har någon sal alls som platserna, salstypen och årskurserna tillåter läggs lektionen utan sal");
  });

  it("says that a time where every room that fits is taken is not used, as the dialog's own line for it does", () => {
    expect(sv.fillDialog.reasons.NO_ROOM).toContain("salarna är upptagna eller stängda");
    expect(MANUAL).toContain("En tid där varje sådan sal är upptagen eller stängd tas inte");
  });
});
