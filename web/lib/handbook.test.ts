import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import sv from "../messages/sv.json";
import { FIRST_SCHEDULE_SECTION, HANDBOOKS, handbookOfRole, handbookReturn, type Handbook } from "./handbook";
import { handbookPage } from "./handbook-page";

/**
 * The handbooks in the app. What a page or the handbook itself says is in a section must be there: a section that is renumbered or renamed fails
 * here until every text that names it follows.
 */
const folder = path.join(__dirname, "../../docs/manual");
const read = (file: string) => readFileSync(path.join(folder, file), "utf8");
const css = read("manual.css");
const books = Object.keys(HANDBOOKS) as Handbook[];
const source = (book: Handbook) => read(HANDBOOKS[book]);
const flat = (markup: string) => markup.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
const idsOf = (html: string) => new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((found) => found[1]!));

/** Every numbered section of a handbook: "3.9" → "Ditt första schema". */
const sectionsOf = (html: string) =>
  new Map([...html.matchAll(/<h3 id="[a-z0-9-]+"><span class="num">([\d.]+)<\/span>([\s\S]*?)<\/h3>/g)].map((found) => [found[1]!, flat(found[2]!)]));

function strings(value: unknown, at: string): [string, string][] {
  if (typeof value === "string") return [[at, value]];
  return value && typeof value === "object" ? Object.entries(value).flatMap(([key, inner]) => strings(inner, at ? `${at}.${key}` : key)) : [];
}

describe("references into the handbooks", () => {
  const admin = sectionsOf(source("anvandare"));
  /** A message that names the handbook or one of its sections: the administrator's, the only one a page points into. */
  const naming = [...strings(sv, "").map((entry) => ["sv", ...entry]), ...strings(en, "").map((entry) => ["en", ...entry])].filter(([, , text]) =>
    /handbok|manual(en)?,|the manual|avsnitt \d+\.\d+|section \d+\.\d+/i.test(text!),
  );

  it("finds the sections and the messages it holds against each other", () => {
    expect(admin.size).toBeGreaterThan(50);
    expect(naming.map(([language, key]) => `${language} ${key}`)).toEqual(expect.arrayContaining(["sv firstSchedule.help", "sv generate.timeoutAccount.next.TIGHT_WEEK", "en firstSchedule.help"]));
  });

  it("names only sections that are there, under the title they have", () => {
    const wrong = naming.flatMap(([language, key, text]) =>
      [...text!.matchAll(/(\d+\.\d+)(?: (\p{Lu}[^.]*?)(?=\.|$))?/gu)].flatMap(([, number, title]) => {
        const real = admin.get(number!);
        if (!real) return [`${language} ${key}: there is no section ${number}`];
        return title && title !== real ? [`${language} ${key}: section ${number} is "${real}", not "${title}"`] : [];
      }),
    );
    expect(wrong).toEqual([]);
  });

  it.each(books)("has every section its own text names (%s)", (book) => {
    const html = source(book);
    const sections = sectionsOf(html);
    const named = [...html.matchAll(/\((\d+\.\d+)\)|avsnitt (\d+\.\d+)/g)].map((found) => (found[1] ?? found[2])!);
    expect([...new Set(named)].filter((number) => !sections.has(number))).toEqual([]);
  });

  it("points the cards at the anchor of the section they name", () => {
    const heading = source("anvandare").match(new RegExp(`<h3 id="${FIRST_SCHEDULE_SECTION.anchor}"><span class="num">([\\d.]+)</span>`));
    expect(heading?.[1]).toBe(FIRST_SCHEDULE_SECTION.number);
    for (const text of [sv.firstSchedule.help, sv.generate.timeoutAccount.next.TIGHT_WEEK]) expect(text).toContain(`avsnitt ${FIRST_SCHEDULE_SECTION.number} `);
  });
});

describe("a handbook as a page", () => {
  it.each(books)("has its stylesheet, a contents of links that lead somewhere, and its tables in frames that scroll (%s)", (book) => {
    const html = source(book);
    const page = handbookPage(html, css);
    expect(page).not.toContain("<!--STYLES-->");
    expect(page).toContain("@media screen");
    expect(page).toContain('<meta name="viewport"');
    expect(page).not.toContain("data-pg");

    const rows = html.match(/data-pg="/g)!.length;
    expect(page.match(/<li><a href="#/g)).toHaveLength(rows);
    // A chapter's sections stand in its row, as a list in a list must.
    const contents = page.slice(page.indexOf('<div class="toc'), page.indexOf('<section class="chapter"'));
    expect(contents).not.toMatch(/<\/li>\s*<ol>/);
    expect(contents.match(/<li>/g)!.length).toBe(contents.match(/<\/li>/g)!.length);

    const ids = idsOf(page);
    expect([...page.matchAll(/href="#([^"]+)"/g)].map((found) => found[1]!).filter((anchor) => !ids.has(anchor))).toEqual([]);

    const tables = html.match(/<table\b/g)!.length;
    expect(page.match(/<div class="table-scroll" role="group" aria-label="Tabell" tabindex="0"><table\b/g)).toHaveLength(tables);
    expect(page.match(/<\/table><\/div>/g)).toHaveLength(tables);
    expect(page.match(/<main>/g)).toHaveLength(1);
    expect(page.match(/<\/main>/g)).toHaveLength(1);
  });

  it("takes a dollar in the stylesheet as a dollar, and will not serve a file it cannot style", () => {
    expect(handbookPage("<head><!--STYLES--></head>", 'a::after { content: "$&" }')).toContain('content: "$&"');
    expect(() => handbookPage("<head></head>", css)).toThrow("STYLES");
  });
});

describe("where a sign-in may go back to", () => {
  it("is one of the three handbooks, and a section of it", () => {
    expect(handbookReturn("anvandare")).toBe("/handbok/anvandare");
    expect(handbookReturn("anvandare#s39")).toBe("/handbok/anvandare#s39");
    expect(handbookReturn("larare#skyddad-identitet")).toBe("/handbok/larare#skyddad-identitet");
    expect(handbookReturn("vardnadshavare#ch1")).toBe("/handbok/vardnadshavare#ch1");
  });

  it.each([undefined, null, "", ["anvandare"], "admin", "//elsewhere.example", "https://elsewhere.example", "anvandare/../admin", "anvandare?next=//x", "anvandare#", "anvandare#a b", "larare#s1\n"])(
    "is nowhere for %j",
    (value) => expect(handbookReturn(value)).toBeNull(),
  );

  it("is each role's own handbook from the menu, and none for a pupil", () => {
    expect([handbookOfRole("SCHOOL_ADMIN"), handbookOfRole("TEACHER"), handbookOfRole("GUARDIAN"), handbookOfRole("STUDENT")]).toEqual(["anvandare", "larare", "vardnadshavare", null]);
  });
});
