import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * The toasts' colours (sonner's rich colours, app/globals.css over them): every kind's text is 4.5:1 or more on its own background, in both of sonner's themes.
 * The two sheets are read as they ship, so an upgrade of sonner that changes a colour, or its way of setting one, falls here.
 */

const sonner = readFileSync(join(__dirname, "../node_modules/sonner/dist/styles.css"), "utf8");
const ours = readFileSync(join(__dirname, "../app/globals.css"), "utf8");
const KINDS = ["success", "info", "warning", "error"] as const;

/** The declarations of the rule whose selector is exactly this, from a sheet. */
function declarations(sheet: string, selector: string): Map<string, string> {
  const at = sheet.indexOf(`${selector} {`);
  const body = at < 0 ? "" : sheet.slice(sheet.indexOf("{", at) + 1, sheet.indexOf("}", at));
  return new Map([...body.matchAll(/([a-z-]+):\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]));
}

/** Only its custom properties. */
const rule = (sheet: string, selector: string): Map<string, string> =>
  new Map([...declarations(sheet, selector)].filter(([name]) => name.startsWith("--")));

/** Sonner's own rule for a theme: one that has gone says so, instead of a TypeError further down. */
function theirsFor(theme: "light" | "dark"): Map<string, string> {
  const found = rule(sonner, `[data-sonner-toaster][data-sonner-theme='${theme}']`);
  expect(found.size, `sonner's sheet has no [data-sonner-theme='${theme}'] rule of the shape this test reads`).toBeGreaterThan(0);
  return found;
}

function rgb(colour: string): [number, number, number] {
  const [h, s, l] = /hsl\((\d+),\s*(\d+)%,\s*(\d+)%\)/.exec(colour)!.slice(1).map(Number) as [number, number, number];
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))) / 255;
  };
  return [channel(0), channel(8), channel(4)];
}

const luminance = (colour: string): number => {
  const [r, g, b] = rgb(colour).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string): number => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
};

describe("the toasts' colours", () => {
  it.each(["light", "dark"] as const)("are 4.5:1 or more for every kind in sonner's %s theme", (theme) => {
    const theirs = theirsFor(theme);
    // Our rule outweighs sonner's for the same element, so what it names wins.
    const colours = new Map([...theirs, ...rule(ours, `html [data-sonner-toaster][data-sonner-theme="${theme}"]`)]);
    const measured = KINDS.map((kind) => [kind, contrast(colours.get(`--${kind}-text`)!, colours.get(`--${kind}-bg`)!)] as const);
    expect(measured.filter(([, ratio]) => !(ratio >= 4.5)).map(([kind, ratio]) => `${kind} ${ratio.toFixed(2)}`)).toEqual([]);
  });

  it.each(KINDS)("sonner still paints a %s toast from the custom properties the override sets", (kind) => {
    const painted = declarations(sonner, `[data-rich-colors='true'][data-sonner-toast][data-type='${kind}']`);
    expect([painted.get("background"), painted.get("color")]).toEqual([`var(--${kind}-bg)`, `var(--${kind}-text)`]);
  });

  it("measures as a browser does: sonner's own light green is the 4.3 axe reported, so the override is what lifts it", () => {
    const theirs = theirsFor("light");
    expect(contrast(theirs.get("--success-text")!, theirs.get("--success-bg")!)).toBeLessThan(4.5);
    expect(rule(ours, 'html [data-sonner-toaster][data-sonner-theme="light"]').size).toBe(KINDS.length);
  });
});
