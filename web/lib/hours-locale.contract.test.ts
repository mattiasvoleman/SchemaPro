import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { formatHours } from "@/lib/teaching-hours";
import { formatH } from "@/lib/timplan-view";

/*
 * HOURS IN THE READER'S LANGUAGE (g733 F12). The two formatters write the Swedish decimal comma when nothing else is said, so a page that
 * forgets to pass its locale writes "35,6 h" on an English page and no test of a Swedish page sees it.
 */
const ROOT = join(__dirname, "..");
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name) ? [path] : [];
  });

/** The argument text of each call of `name(` in the source, the parentheses balanced. */
const calls = (source: string, name: string): string[] =>
  [...source.matchAll(new RegExp(String.raw`(?<![\w.])${name}\(`, "g"))].map((match) => {
    let depth = 1;
    let at = match.index + match[0].length;
    while (depth > 0 && at < source.length) {
      depth += source[at] === "(" ? 1 : source[at] === ")" ? -1 : 0;
      at += 1;
    }
    return source.slice(match.index + match[0].length, at - 1);
  });

describe("hours are written in the reader's language", () => {
  it("writes a point in English and the comma in Swedish", () => {
    expect([formatH(35.55), formatH(35.55, "en"), formatH(40, "en")]).toEqual(["35,6", "35.6", "40"]);
    expect([formatHours(2133), formatHours(2133, "en"), formatHours(120, "en"), formatHours(Number.NaN, "en")]).toEqual(["35,6 h", "35.6 h", "2 h", "0 h"]);
  });

  it("is told the language by every page and component that writes hours", () => {
    const files = ["app", "components"].flatMap((root) => sources(join(ROOT, root)));
    const found = files.flatMap((file) =>
      ["formatH", "formatHours"].flatMap((name) => calls(readFileSync(file, "utf8"), name).map((args) => ({ file: relative(ROOT, file), name, args }))),
    );
    // A walk that found no call would pass the line below. coverage-delivered-tab.tsx names another formatter `formatHours` and passes it the locale too.
    expect(found.length).toBeGreaterThan(15);
    expect(found.filter((call) => !/,\s*locale$/.test(call.args.trim())).map((call) => `${call.file}: ${call.name}(${call.args})`)).toEqual([]);
  });
});
