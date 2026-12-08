import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CARD_PALETTE, cardColour, NEUTRAL_COLOUR, paletteColour } from "./card-palette";

/*
 * The colours a card can have (E8 PR 3), held to the page's own: a card is a ten per cent tint of its colour over `--card` with the colour as its left border, so the colour must stand three to one
 * (WCAG 1.4.11, a graphical object that is understood by colour) against the card of the light scheme and of the dark one, read off the stylesheet and not written here a second time.
 */
const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8");
function variable(block: "root" | "dark", name: string): [number, number, number] {
  const start = block === "root" ? css.indexOf(":root {") : css.indexOf(".dark {");
  const match = new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%`).exec(css.slice(start));
  if (!match) throw new Error(`--${name} is not in the ${block} block`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}
const rgbOfHsl = ([h, s, l]: [number, number, number]): [number, number, number] => {
  const sat = s / 100;
  const light = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(light, 1 - light);
  const f = (n: number) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
};
const rgbOfHex = (hex: string): [number, number, number] => [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16)) as [number, number, number];
const luminance = ([r, g, b]: [number, number, number]) => {
  const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const contrast = (a: [number, number, number], b: [number, number, number]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
/** The distance of two colours in OKLab, times a hundred (a difference of two or three is the least that can be seen, and ten is plainly another colour). */
const oklab = (rgb: [number, number, number]): [number, number, number] => {
  const lin = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = rgb.map(lin) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};
const distance = (a: [number, number, number], b: [number, number, number]) => {
  const [x, y] = [oklab(a), oklab(b)];
  return 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};
/**
 * How the colour looks to an eye that lacks a kind of cone: Machado, Oliveira and Fernandes (2009), severity 1,0, applied to linear RGB and clamped. The three are the ones a reader who "does not tell
 * red from green or blue from yellow" has; the palette is held to them by the same distance as for normal sight.
 */
const CVD = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
} as const;
const seenBy = (kind: keyof typeof CVD, rgb: [number, number, number]): [number, number, number] => {
  const lin = rgb.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  const out = CVD[kind].map((row) => Math.max(0, Math.min(1, row[0] * lin[0] + row[1] * lin[1] + row[2] * lin[2])));
  // back to sRGB (0-255), so that `distance` can take it as it takes any colour
  return out.map((v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)) as [number, number, number];
};
/** `colour` at ten per cent over `under`: the card's own tint. */
const tinted = (colour: [number, number, number], under: [number, number, number]): [number, number, number] => colour.map((c, index) => c * 0.1 + under[index]! * 0.9) as [number, number, number];

const SCHEMES = [
  ["light", rgbOfHsl(variable("root", "card"))],
  ["dark", rgbOfHsl(variable("dark", "card"))],
] as const;

describe("the palette", () => {
  it.each(SCHEMES)("stands three to one against the card (and its own tint) in the %s scheme, for every colour", (_scheme, card) => {
    for (const hex of [...CARD_PALETTE, NEUTRAL_COLOUR]) {
      const colour = rgbOfHex(hex);
      expect(contrast(colour, card), `${hex} on the card`).toBeGreaterThanOrEqual(3);
      expect(contrast(colour, tinted(colour, card)), `${hex} on its own tint`).toBeGreaterThanOrEqual(3);
    }
  });

  it("holds ten colours that are all different, and a neutral that is none of them", () => {
    expect(new Set(CARD_PALETTE).size).toBe(10);
    expect(CARD_PALETTE as readonly string[]).not.toContain(NEUTRAL_COLOUR);
  });

  it("keeps every colour at least ten apart from every other (OKLab, times a hundred): a colour that is added must stand as far from the others", () => {
    for (const [index, hex] of CARD_PALETTE.entries()) {
      for (const other of [...CARD_PALETTE.slice(index + 1), NEUTRAL_COLOUR]) {
        expect(distance(rgbOfHex(hex), rgbOfHex(other)), `${hex} and ${other}`).toBeGreaterThanOrEqual(10);
      }
    }
  });
});

describe("the palette for a reader who lacks a cone (F2 of g653)", () => {
  const colours = [...CARD_PALETTE, NEUTRAL_COLOUR];
  const pairs = colours.flatMap((hex, index) => colours.slice(index + 1).map((other) => [hex, other] as const));

  it.each(["protan", "deutan", "tritan"] as const)("keeps every pair at least seven apart for a %s eye (OKLab, times a hundred): none is the 0,3 of olive and orange that the first palette had for a protan", (kind) => {
    for (const [hex, other] of pairs) {
      expect(distance(seenBy(kind, rgbOfHex(hex)), seenBy(kind, rgbOfHex(other))), `${hex} and ${other} for a ${kind} eye`).toBeGreaterThanOrEqual(7);
    }
  });

  it("finds what was wrong with the first palette, so that the test above can fail: olive and orange were 0,3 apart for a protan eye and magenta and sky blue 1,5 for a deutan (g653)", () => {
    expect(distance(seenBy("protan", rgbOfHex("#4d7c0f")), seenBy("protan", rgbOfHex("#ea580c")))).toBeLessThan(1);
    expect(distance(seenBy("deutan", rgbOfHex("#c026d3")), seenBy("deutan", rgbOfHex("#0284c7")))).toBeLessThan(2);
  });
});

describe("what a card is coloured by", () => {
  const lesson = { subjectId: "s1", teacherId: "t1", roomId: "r1" };

  it("is the subject's own colour as before when the school gave it one, and the page's fallback otherwise", () => {
    expect(cardColour("subject", lesson, "#123456")).toBe("#123456");
    expect(cardColour("subject", lesson)).toBe(cardColour("subject", { ...lesson, teacherId: "t9", roomId: "r9" }));
  });

  it("is a teacher's colour in the teacher's mode, and the same colour for the same teacher whatever the lesson is", () => {
    expect(cardColour("teacher", lesson, "#123456")).toBe(paletteColour("t1"));
    expect(cardColour("teacher", { ...lesson, subjectId: "s2", roomId: "r2" })).toBe(paletteColour("t1"));
    expect(CARD_PALETTE as readonly string[]).toContain(paletteColour("t1"));
  });

  it("is a room's in the room's mode", () => {
    expect(cardColour("room", lesson)).toBe(paletteColour("r1"));
  });

  it("is the neutral colour for a lesson with no teacher, or no room, in the mode that asks for one", () => {
    expect(cardColour("teacher", { subjectId: "s1", teacherId: null, roomId: "r1" })).toBe(NEUTRAL_COLOUR);
    expect(cardColour("room", { subjectId: "s1" })).toBe(NEUTRAL_COLOUR);
    expect(cardColour("subject", { subjectId: "s1" })).not.toBe(NEUTRAL_COLOUR);
  });

  it("spreads the ids of a school over the palette: none of a hundred teachers is outside it, and most of the ten are used", () => {
    const used = new Set(Array.from({ length: 100 }, (_, index) => paletteColour(`11111111-1111-4111-8111-${String(index).padStart(12, "0")}`)));
    expect(used.size).toBeGreaterThanOrEqual(9);
    for (const colour of used) expect(CARD_PALETTE as readonly string[]).toContain(colour);
  });
});
