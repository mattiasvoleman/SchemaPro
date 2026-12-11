import { describe, expect, it } from "vitest";
import { fillVersionName, fillWhatOf, hasVisibleName, versionLabel, type FillWhat } from "@/lib/version-name";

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

describe("the version a Ta in saves before it (g529 L-10)", () => {
  it("is named in Swedish, for the class, the year and the school, and by nothing when there is nothing to see to name it by", () => {
    expect(fillVersionName({ kind: "CLASS", name: "7A" })).toBe("Före påfyllning: 7A");
    expect(fillVersionName({ kind: "GRADE", grade: 7 })).toBe("Före påfyllning: årskurs 7");
    expect(fillVersionName({ kind: "SCHOOL" })).toBe("Före påfyllning: hela skolan");
    expect(fillVersionName({ kind: "CLASS", name: "" })).toBeNull();
    expect(fillVersionName({ kind: "CLASS", name: " \u200b " })).toBeNull();
  });

  it("is read back as what was asked, in the shape the page writes now, the English one it wrote before, and the gateway's own", () => {
    expect(fillWhatOf("Före påfyllning: 7A")).toEqual({ kind: "CLASS", name: "7A" });
    expect(fillWhatOf("Före påfyllning: årskurs 7")).toEqual({ kind: "GRADE", grade: 7 });
    expect(fillWhatOf("Före påfyllning: hela skolan")).toEqual({ kind: "SCHOOL" });
    expect(fillWhatOf("Före påfyllning")).toEqual({ kind: "PLAIN" });
    expect(fillWhatOf("Before fill: 7A")).toEqual({ kind: "CLASS", name: "7A" });
    expect(fillWhatOf("Before fill: year 7")).toEqual({ kind: "GRADE", grade: 7 });
    expect(fillWhatOf("Before fill: the whole school")).toEqual({ kind: "SCHOOL" });
    expect(fillWhatOf("Before fill")).toEqual({ kind: "PLAIN" });
    // What is not the fill's: a name the school gave, and another system name.
    for (const name of ["Före påfyllningen", "Min egen", "Före byte", " Före påfyllning: 7A"]) expect(fillWhatOf(name)).toBeNull();
  });

  it("reads a year of two digits (a tioårig läsår's 10) and the name an earlier build wrote for a class it had no name for, with the colon last, as what they are (g530)", () => {
    expect(fillWhatOf("Före påfyllning: årskurs 10")).toEqual({ kind: "GRADE", grade: 10 });
    expect(fillWhatOf("Before fill: year 10")).toEqual({ kind: "GRADE", grade: 10 });
    expect(fillWhatOf("Före påfyllning: ")).toEqual({ kind: "PLAIN" });
    expect(fillWhatOf("Before fill: ")).toEqual({ kind: "PLAIN" });
  });

  it("tells two rounds of one year apart, and reads the round back", () => {
    expect(fillVersionName({ kind: "GRADE", grade: 9, round: 2 })).toBe("Före påfyllning: årskurs 9, omgång 2");
    expect(fillWhatOf("Före påfyllning: årskurs 9, omgång 2")).toEqual({ kind: "GRADE", grade: 9, round: 2 });
    // A class whose name ends like that is not a year's round.
    expect(fillWhatOf("Före påfyllning: 9B, omgång 2")).toEqual({ kind: "CLASS", name: "9B, omgång 2" });
  });

  it("is worded for the reader by versionLabel, and left as written where no one words it", () => {
    const words = (what: FillWhat): string => (what.kind === "CLASS" ? `klass ${what.name}` : what.kind === "GRADE" ? `år ${what.grade}` : what.kind === "SCHOOL" ? "skolan" : "påfyllning");
    expect(versionLabel("Före påfyllning: 7A", (restored) => restored, words)).toBe("klass 7A");
    expect(versionLabel("Före påfyllning: årskurs 7", (restored) => restored, words)).toBe("år 7");
    expect(versionLabel("Före påfyllning", (restored) => restored, words)).toBe("påfyllning");
    expect(versionLabel("Före påfyllning: 7A", (restored) => restored)).toBe("Före påfyllning: 7A");
    // The version a restore saves of a fill's version (every Ångra of a Ta in) is worded inside as well as outside: the system named both.
    expect(versionLabel('Före återställning av "Före påfyllning: 7A"', (restored) => `«${restored}»`, words)).toBe("«klass 7A»");
    expect(versionLabel('Före återställning av "Före återställning av "Före påfyllning: hela skolan""', (restored) => `«${restored}»`, words)).toBe("««skolan»»");
    // A name the school gave stays as it was written, inside a restore's name as outside.
    expect(versionLabel('Före återställning av "Före vårjusteringar"', (restored) => `«${restored}»`, words)).toBe("«Före vårjusteringar»");
  });
});
