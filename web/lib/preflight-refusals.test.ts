import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PREFLIGHT_REFUSAL_CODES } from "./preflight-refusals";

/*
 * The refusals the gateway makes before the engine is asked, as the page names them (Öppna brädet is not offered after one: the review of #669, LÅG-2). The page's list is the gateway's
 * list: a fifth refusal the gateway learns is one the page has to know, or it offers a link to lessons the engine never left.
 */

const GATEWAY = readFileSync(join(__dirname, "..", "..", "src", "optimization", "suggestions.ts"), "utf8");

describe("the refusals before the engine", () => {
  it("are the gateway's own, in its order", () => {
    const list = /PREFLIGHT_REFUSAL_CODES: readonly string\[\] = \[([^\]]*)\]/.exec(GATEWAY)![1]!;
    const codes = [...list.matchAll(/'([A-Z_]+)'/g)].map((match) => match[1]);
    expect(codes.length).toBeGreaterThanOrEqual(4);
    expect([...PREFLIGHT_REFUSAL_CODES]).toEqual(codes);
  });
});
