import { describe, expect, it } from "vitest";
import { hasVisibleName, versionLabel } from "@/lib/version-name";

describe("hasVisibleName: a name the reader can see (g518 L-7)", () => {
  it.each([
    ["nothing", ""],
    ["blanks", "  \t "],
    ["a no-break space", " "],
    ["a zero-width space", "​"],
    ["zero-width joiners and a byte order mark", "‍‌﻿"],
    ["a word joiner among blanks", " ⁠ "],
    ["a soft hyphen", "­"],
    ["direction marks", "‎‏"],
    ["the blank braille pattern", "\u2800"],
    ["hangul fillers", "\u115F\u1160\u3164\uFFA0"],
    ["khmer inherent vowels and a grapheme joiner", "\u17B4\u17B5\u034F"],
  ])("is false for %s", (_what, name) => {
    expect(hasVisibleName(name)).toBe(false);
  });

  it.each([["a letter", "V"], ["a digit among zero-width spaces", "​1​"], ["an emoji", "📅"], ["a name", "Före vårjusteringar"]])(
    "is true for %s",
    (_what, name) => {
      expect(hasVisibleName(name)).toBe(true);
    },
  );
});

describe("versionLabel: the safety version of a restore in the reader's language", () => {
  const of = (restored: string) => `«${restored}»`;

  it("says the name of the version a restore saved in the reader's words, keeping the name it saved for", () => {
    expect(versionLabel('Före återställning av "Före vårjusteringar"', of)).toBe("«Före vårjusteringar»");
  });

  it("says the older safety versions too, the ones named in English before the name was Swedish (g527)", () => {
    expect(versionLabel('Before restore of "Före vårjusteringar"', of)).toBe("«Före vårjusteringar»");
  });

  it("keeps a name with quotes and line breaks inside it whole", () => {
    expect(versionLabel('Före återställning av "Vår "v2"\nrad"', of)).toBe('«Vår "v2"\nrad»');
  });

  it("shows any other name as it was written, the other names the system gives and a name the school gave", () => {
    for (const name of ["Före byte", "Publicering 2026-08-17–2026-12-18", "Min egen", 'Före återställning av Före', 'Före återställning av "oavslutad']) {
      expect(versionLabel(name, of)).toBe(name);
    }
  });
});
