import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * THE LAYERS THE BOARD DRAWS A PROPOSAL WITH AND THE HOOK THAT SAYS ONE IS IN VIEW (E8, g648b F28). `useProposalShown` (lib/use-proposal-shown.ts) names the stores of the proposals by hand, and the
 * page shows the board, which is the only view with a layer for them, while one is in view. A layer added to `boardBehind` whose store the hook does not read would draw on a board the page had
 * turned into the overview, or not draw at all: this reads the layers `board-behind.tsx` is made of, each layer's store, and the hook, and holds the three to each other.
 */

const ROOT = join(__dirname, "..", "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

describe("the layers of the board and useProposalShown", () => {
  const board = read("components/schedule/board-behind.tsx");
  const layers = [...(board.match(/behindOf\(([^)]*)\)\s*;/g) ?? []).flatMap((call) => [...call.matchAll(/\b([a-z]+)Behind\b/g)].map((match) => match[1]!))];

  it("finds the layers the board is made of", () => {
    expect([...new Set(layers)].sort()).toEqual(["fill", "swap"]);
  });

  it.each([...new Set(layers)])("reads the store of the %s layer in the hook", (layer) => {
    const source = read(`components/schedule/${layer}-behind.tsx`);
    const store = new RegExp(`import \\{ (${layer}Preview) \\} from "@/lib/${layer}-store"`).exec(source);
    expect(store, `${layer}-behind.tsx reads no ${layer}Preview`).not.toBeNull();
    const hook = read("lib/use-proposal-shown.ts");
    expect(hook).toContain(`${store![1]}.subscribe(notify)`);
    expect(hook).toContain(`${store![1]}.get() !== null`);
  });
});
