import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, När ett förslag nekas) lists what a refused Tillämpa says. Besides the three the list has, an apply that would put a lesson against a rule the
 * schedule holds is answered 409 SWAP_BREAKS_BOARD_RULE (src/swaps/swaps.service.ts), the sentence of which is the web catalogue's, and one that would double-book the
 * teacher, a room or the class gets the clash rule's own sentence (useApplyProposal in components/schedule/swap-dialog.tsx: every 409 not named is said by apiErrorText and
 * asks for new proposals).
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");

describe("anvandarmanual 5.3: when Tillämpa is refused", () => {
  it("says the sentence of a swap that breaks a rule the schedule holds, as the catalogue words it", () => {
    expect(MANUAL).toContain(sv.common.codes.SWAP_BREAKS_BOARD_RULE);
  });

  it("says that a double booking made meanwhile is told as it is for a move by hand", () => {
    expect(MANUAL).toContain("skulle dubbelbokas står samma mening som vid en flytt för hand");
  });
});
