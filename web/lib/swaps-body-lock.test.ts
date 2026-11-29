import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/*
 * The text under the title of Byten och flyttar (swaps.body) said that the lessons that trade times "stay generated, so the next Generera can move them again: lock them if
 * they are to stay". Since E4 (beslut 2) every swap locks the lessons it moves, a lesson of a parallel block whose other lessons are not locked excepted
 * (src/swaps/swaps.service.ts, `locks`; src/swaps/swap-block-lock.ts), and the toast after Tillämpa says so (swaps.lockedByMove). The manual (5.3, Vad förslagen inte prövar)
 * says it as the gateway does, and the dialog beside it must not say the opposite.
 */
describe("swaps.body: what a swap does to the lock", () => {
  it("does not tell the reader to lock the lessons that trade times themselves", () => {
    expect(sv.swaps.body).not.toContain("står kvar som genererade");
    expect(en.swaps.body).not.toContain("stay generated");
  });

  it("says, as the toast after Tillämpa does, that they are locked and that Ångra takes the lock off", () => {
    expect(sv.swaps.body).toContain("blir låsta");
    expect(sv.swaps.body).toContain("Ångra tar låset av igen");
    expect(sv.swaps.lockedByMove).toContain("Ångra tar låset av");
    expect(en.swaps.body).toContain("are locked");
    expect(en.swaps.body).toContain("Undo takes the lock off again");
  });
});
