// A step handed to the undo history after its write has been answered (`history.push`) is a step that Ctrl+Z does not know of while the answer is on its way: the
// undo then takes back the change BEFORE it. A write goes through `history.write`, which hands the step over inside it. This is the list of what does not, and why.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const WEB = join(__dirname, "..");

/** The files that hand a step to the history outside a write, each with the reason it may. */
const PUSHES: Record<string, string> = {
  "lib/placement-write.ts": "Placeringar saves one change at a time: its page answers an undo pressed meanwhile with waitSaving, and takes nothing back",
};

/** `history.push(`, `history.current.push(`, `acts.current.history.push(` and `{ push } = history`, and not the browser's own `history.pushState`. */
const PUSH = /\bhistory(?:\.current)?\s*\??\.push\s*\(|\{[^{}]*\bpush\b[^{}]*\}\s*=\s*(?:\w+\.)*history\b/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec|fixture)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("what hands a step to the undo history outside a write", () => {
  const found = ["app", "components", "lib"]
    .flatMap((dir) => sources(join(WEB, dir)))
    .filter((path) => PUSH.test(readFileSync(path, "utf8")))
    .map((path) => relative(WEB, path).split(sep).join("/"))
    .sort();

  it("is what the list says, each with its reason", () => {
    expect(found).toEqual(Object.keys(PUSHES).sort());
  });

  it("is found in every form it is written in, and the browser's history is not taken for it", () => {
    for (const text of ["history.push({", "acts.current.history.push({", "history.current.push(step)", "const { push, clear } = history;", "const { push } = actions.history;"]) {
      expect(PUSH.test(text), text).toBe(true);
    }
    for (const text of ["window.history.pushState(null, \"\")", "router.push(\"/\")", "await history.write(async (push) => {", "const { undo, redo } = history;"]) {
      expect(PUSH.test(text), text).toBe(false);
    }
  });
});
