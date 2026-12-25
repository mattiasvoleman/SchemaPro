import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import sv from "../messages/sv.json";
import { LEFT_REASONS } from "./first-schedule";

/**
 * HANDBOKEN 3.9 AND THE PANEL (F1d). The handbook explains each reason the panel writes under *Det som inte lades*, quoting the panel's own sentence, and the panel names the
 * section by its title. A reason the panel gains, or a sentence that is worded anew, fails here until the handbook says the same.
 */
const manual = readFileSync(path.join(__dirname, "../../docs/manual/anvandarmanual.html"), "utf8");
const flat = (markup: string): string => markup.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
const rows = new Map(
  [...manual.matchAll(/<tr data-reason="([A-Z_]+)"><td class="k">([\s\S]*?)<\/td>([\s\S]*?)<\/tr>/g)].map((row) => [row[1]!, { says: flat(row[2]!), rest: flat(row[3]!) }]),
);

describe("the handbook on Lägg ett första schema", () => {
  it("has a row for every reason the panel has a sentence for, and no other", () => {
    expect([...rows.keys()].sort()).toEqual([...LEFT_REASONS].sort());
  });

  it.each([...LEFT_REASONS])("quotes the panel's sentence for %s and says something of it", (reason) => {
    const row = rows.get(reason)!;
    expect(row.says).toBe(sv.firstSchedule.reasons[reason]);
    expect(row.rest.length).toBeGreaterThan(20);
  });

  it("has the section the panel points to, under the number and title it says", () => {
    const heading = manual.match(/<h3 id="s39"><span class="num">([\d.]+)<\/span>([^<]+)<\/h3>/)!;
    expect(sv.firstSchedule.help).toContain(`avsnitt ${heading[1]} ${heading[2]}`);
    const section = manual.slice(heading.index, manual.indexOf("</section>", heading.index));
    expect(section).toContain('<h4 id="lagg-forsta">');
    expect(section).toContain("data-reason=");
  });
});
