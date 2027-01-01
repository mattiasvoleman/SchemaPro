import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ASSESSED, contactFromEnv, REPORT_URL, statement, TEMPLATE, toMarkdown } from "./statement";

const { intro, sections } = statement(TEMPLATE);

/**
 * The statement is published twice, as the page and as
 * docs/tillganglighetsredogorelse.md, and the two must be one text: a
 * huvudman reading the file has to be reading what visitors see.
 */

const DOC = path.resolve(__dirname, "../../../../docs/tillganglighetsredogorelse.md");

describe("tillgänglighetsredogörelsen", () => {
  it("is the same text in docs/ as on the page", () => {
    if (process.env.UPDATE_STATEMENT) writeFileSync(DOC, toMarkdown(TEMPLATE));
    expect(readFileSync(DOC, "utf8")).toBe(toMarkdown(TEMPLATE));
  });

  it("has every section of Digg's model, in its order", () => {
    expect(sections.map((section) => section.heading)).toEqual([
      "Hur tillgänglig är tjänsten?",
      "Vad kan du göra om du inte kan använda delar av tjänsten?",
      "Rapportera brister i tjänstens tillgänglighet",
      "Tillsyn",
      "Teknisk information om tjänstens tillgänglighet",
      "Innehåll som inte är tillgängligt",
      "Bristande förenlighet med lagkraven",
      "Innehåll som inte omfattas av lagen",
      "Hur vi har testat tjänsten",
    ]);
  });

  it("sends a complaint to the supervising authority's own form, and no longer names the one that ceased", () => {
    expect(toMarkdown()).toContain(`](${REPORT_URL})`);
    expect(new URL(REPORT_URL).hostname).toBe("digitaliseringsmyndigheten.se");
    expect(toMarkdown(contactFromEnv({}))).not.toMatch(/\bDigg\b|digg\.se/);
  });

  it("keeps Digg's placeholders in the template, and invents no details", () => {
    const text = toMarkdown(TEMPLATE);
    expect(text).toContain("{Huvudmannens namn}");
    expect(text).toContain("{e-postadress}");
    expect(text).toContain("{telefonnummer}");
    expect(text).not.toMatch(/[\w.-]+@[\w-]+\.\w+/);
    expect(text).not.toMatch(/\b0\d{1,3}[- ]\d/);
  });

  it("never shows a placeholder to the public: without configuration it says the details are missing", () => {
    const text = toMarkdown(contactFromEnv({}));
    expect(text).not.toMatch(/[{}]/);
    expect(text).toContain("Kontaktuppgifterna för tillgänglighetsfrågor är inte inlagda ännu.");
    expect(text).toContain("Rastra Schema är skolans tjänst");
    // Still the authority's route, which needs no configuration.
    expect(text).toContain(`](${REPORT_URL})`);
  });

  it("names the deployment's huvudman and contact details when they are configured", () => {
    const text = toMarkdown(
      contactFromEnv({
        ACCESSIBILITY_ORGANISATION: " Exempelkommunen ",
        ACCESSIBILITY_EMAIL: "tillganglighet@kommun.example",
        ACCESSIBILITY_PHONE: "000-00 00 00",
        ACCESSIBILITY_RESPONSE_DAYS: "5",
      }),
    );
    expect(text).toContain("Exempelkommunen står bakom Rastra Schema");
    expect(text).toContain("- E-post: [tillganglighet@kommun.example](mailto:tillganglighet@kommun.example)");
    expect(text).toContain("- Telefon: 000-00 00 00");
    expect(text).toContain("Vi svarar normalt inom 5 arbetsdagar.");
    expect(text).not.toContain("inte inlagda");
  });

  // DEPLOYMENT.md §6 accepts a phone without an e-mail: the page then gives
  // the phone in both places and never also says the details are missing.
  it("with only a phone, reports to that phone and does not say the details are missing", () => {
    const text = toMarkdown(contactFromEnv({ ACCESSIBILITY_PHONE: "000-00 00 00" }));
    expect(text).toContain("- Telefon: 000-00 00 00");
    expect(text).toContain("meddela oss så att vi får veta att problemet finns: ring 000-00 00 00.");
    expect(text).not.toContain("inte inlagda");
  });

  it("names Schemavisaren in its scope", () => {
    expect(JSON.stringify(intro)).toContain("Schemavisaren");
  });

  describe("the public page Pseudonymisera en fil (/pseudonymisera)", () => {
    const WEB = path.resolve(__dirname, "../../..");
    const testing = sections.find((section) => section.heading === "Hur vi har testat tjänsten")!;
    const bullets = testing.blocks.flatMap((block) => (block.kind === "ul" ? block.items.map((item) => item.map((part) => (typeof part === "string" ? part : part.text)).join("")) : []));
    const mentions = (text: string) => text.includes("Pseudonymisera en fil");

    it("is in the scope: it is public, and the scope sentence says so", () => {
      const scope = intro.map((block) => JSON.stringify(block)).find((text) => text.includes("Redogörelsen gäller"))!;
      expect(mentions(scope)).toBe(true);
      expect(scope).toContain("utan inloggning");
    });

    it("is said to be checked with axe only while the page has an axe spec that runs in the accessibility project", async () => {
      // The statement says the page is scanned with axe, empty, with a file and with a result, in both languages: that holds while this spec does.
      const spec = readFileSync(path.join(WEB, "e2e/pseudonymiserare.a11y.spec.ts"), "utf8");
      expect(spec).toContain("/sv/pseudonymisera");
      expect(spec).toContain("/en/pseudonymisera");
      // The project as Playwright reads it, not the text of its pattern: a pattern rewritten without changing what it matches fails nothing (g430 L-2).
      const config = (await import("../../../playwright.config")).default;
      const accessibility = config.projects!.find((project) => project.name === "a11y")!;
      expect((accessibility.testMatch as RegExp).test("e2e/pseudonymiserare.a11y.spec.ts")).toBe(true);
      const axe = bullets.find((bullet) => bullet.startsWith("Automatisk granskning med verktyget axe"))!;
      expect(mentions(axe)).toBe(true);
    });

    it("is said to have no saved comparison of what assistive technology is told, and has none", () => {
      // The statement says so while no accessibility-tree baseline is kept for it: a baseline added later makes the sentence untrue, and this fails.
      const baselines = readdirSync(path.join(WEB, "e2e/aria-baselines"));
      expect(baselines.filter((name) => /pseudonym/i.test(name))).toEqual([]);
      expect(readFileSync(path.join(WEB, "e2e/aria.spec.ts"), "utf8")).not.toMatch(/pseudonymisera/i);
      const aria = bullets.find((bullet) => bullet.startsWith("Granskning av vad hjälpmedel får veta"))!;
      expect(aria).toMatch(/Pseudonymisera en fil har ingen sådan sparad jämförelse/);
    });
  });

  it("says the public page was added after the date of the assessment and is not in it (the review of #430, L-1)", () => {
    const text = sections.flatMap((section) => section.blocks).map((block) => JSON.stringify(block)).join("\n");
    const assessed = text.indexOf(ASSESSED);
    const added = text.indexOf("Sidan Pseudonymisera en fil lades till efter det datumet och ingår inte i den bedömningen");
    expect(assessed).toBeGreaterThan(0);
    expect(added).toBeGreaterThan(assessed);
    expect(text.slice(added, added + 260)).toContain("inget test med skärmläsare");
  });

  describe("the automatic tests of what opens on a page (A11y-1)", () => {
    const WEB = path.resolve(__dirname, "../../..");
    const text = sections.flatMap((section) => section.blocks).map((block) => JSON.stringify(block)).join("\n");

    it("says that every button of a page is pressed with the keyboard and what opens is tried, and the spec does it in the accessibility project", () => {
      expect(text).toContain("alla knappar som syns i sidans huvuddel när sidan har laddats tas med tangentbordet och trycks med Enter");
      // "Fits" is both ways (e2e/overlays.ts, fitsThePhone), and the crawl numbers the buttons the loaded page shows (g783).
      expect(text).toContain("ska rymmas på telefonen");
      const measure = readFileSync(path.join(WEB, "e2e/overlays.ts"), "utf8");
      expect(measure).toContain("box.x + box.width > width + 0.5");
      expect(measure).toContain("box.y + box.height > height + 0.5");
      expect(text).toContain("alla knappar trycks en gång till i mobilbredd");
      expect(text).toContain("det som då öppnades (de trettio första, och tio av dem som framtagna knappar öppnade) prövas om");
      expect(text).toContain("axe högst tjugofem olika per sida");
      expect(text).toContain("Tar ett sådant tryck direkt fram knappar med andra namn än de som fanns på sidan när den laddades trycks också de, en nivå ned och en av varje namn.");
      expect(text).toContain("Inte tryckta är formulärens skickaknappar, flikar, avstängda knappar, länkar, knapparna inuti det som har öppnats, knappar som kommer fram först efter två tryck, knappar som kommer fram först när sidan har läst in något efter trycket och knappar som finns först när det som öppnades har stängts.");
      // The crawl is one module, run in thirds by three files of the project: every page is in one of them.
      for (const [file, call] of [["0-overlays", "crawlPages(0);"], ["a11y-overlays", "crawlPages(1);"], ["overlays", "crawlPages(2);"]] as const) expect(readFileSync(path.join(WEB, `e2e/${file}.a11y.spec.ts`), "utf8")).toContain(call);
      expect(readFileSync(path.join(WEB, "e2e/overlays.a11y.spec.ts"), "utf8")).toContain("crawlShell();");
      const spec = readFileSync(path.join(WEB, "e2e/overlays-crawl.ts"), "utf8");
      expect(spec).toContain("if (at++ % 3 !== part) continue;");
      expect(spec).toContain("const REOPEN = 30;");
      expect(spec).toContain("const REOPEN_BELOW = 10;");
      expect(spec).toContain("await page.setViewportSize(PHONE);");
      expect(spec).toContain("const MAX_AXE = 25;");
      expect(spec).toContain("const PASS_BUDGET_MS = 300_000;");
      expect(spec).toContain("await pressAndAwait(page);");
      expect(readFileSync(path.join(WEB, "e2e/overlays.ts"), "utf8")).toMatch(/export async function pressAndAwait[\s\S]*?await page\.keyboard\.press\("Enter"\);/);
      expect(spec).toContain("for (const route of APP_ROUTES)");
      const config = readFileSync(path.join(WEB, "playwright.config.ts"), "utf8");
      expect(config).toMatch(/name: "a11y",\s+testMatch: \/\(a11y\|a11y-app\|aria\)\\\.spec\\\.ts\//);
    });

    it("names the nine dialogs and panels that need a state, and each has a saved tree and is in the spec", () => {
      const spec = readFileSync(path.join(WEB, "e2e/surfaces.a11y.spec.ts"), "utf8");
      const names = [...spec.matchAll(/^ {4}name: "([a-z-]+)",$/gm)].map((found) => found[1]!);
      expect(names).toHaveLength(9);
      const baselines = readdirSync(path.join(WEB, "e2e/aria-baselines"));
      for (const name of names) expect(baselines, `a saved tree for ${name}`).toContain(`dialog-${name}.yml`);
      for (const said of ["Lägg det som går (med och utan förslag)", "Fråga motorn medan frågan pågår", "Lägg till lektion med Vad kan ligga här", "Flytta", "Skriv in förläggningarna", "Byt plats", "Gör plats", "Lås upp omgången"]) expect(text).toContain(said);
      // The bullet about the saved trees names the same dialogs by their number (g783: it still said six).
      expect(text).toContain("de nio dialoger och paneler som nämns i punkten ovan: sparad jämförelse finns för själva brädet (Grundschema), för blockets dialog och för dessa nio.");
    });

    it("says that it is an automatic test and no manual assessment, and that the date of the assessment stands", () => {
      expect(text).toContain("Det är ett automatiskt prov och ingen manuell bedömning, och det ersätter inte ett test med skärmläsare.");
      expect(text).toContain(`Senaste bedömningen gjordes den ${ASSESSED}`);
    });

    it("says that the English version of the signed-in pages is scanned too, and the page test does it", () => {
      expect(text).toContain("och sidorna efter inloggningen dessutom i den engelska versionen, i datorbredd, i båda temana");
      expect(readFileSync(path.join(WEB, "e2e/a11y-app.spec.ts"), "utf8")).toContain('await page.goto(`/en${route.url}`);');
    });
  });

  describe("what is said of WCAG 2.2 (W3)", () => {
    const WEB = path.resolve(__dirname, "../../..");
    const text = sections.flatMap((section) => section.blocks).map((block) => JSON.stringify(block)).join("\n");

    it("leaves the law's requirement at WCAG 2.1, and says 2.2 was looked at beyond it, after the assessment", () => {
      expect(text).toContain("Kraven är nivå AA i WCAG 2.1");
      expect(text).toContain("Det går utöver lagens krav, och det är ingen bedömning av att tjänsten uppfyller WCAG 2.2.");
      expect(text.indexOf("sex kriterier på nivå A och AA som är nya i WCAG 2.2")).toBeGreaterThan(text.indexOf(ASSESSED));
    });

    it("calls only 2.5.8 and 2.4.11 automatically tested, and they are", () => {
      const automatic = /Automatiskt prövat vid varje ändring: [^"]*/.exec(text)![0];
      expect(automatic.match(/\d\.\d\.\d+/g)).toEqual(["2.5.8", "2.4.11"]);
      expect(readFileSync(path.join(WEB, "lib/wcag-tags.ts"), "utf8")).toContain('"wcag22aa"');
      expect(readFileSync(path.join(WEB, "e2e/axe.ts"), "utf8")).toContain("builder.withTags(WCAG_AA_TAGS)");
      expect(readFileSync(path.join(WEB, "e2e/focus-not-obscured.a11y.spec.ts"), "utf8")).toContain('walk(page, "Shift+Tab")');
      const read = /Genomgånget i koden men inte prövat av en person: [^"]*/.exec(text)![0];
      expect(read.match(/\d\.\d\.\d+/g)).toEqual(["2.5.7", "3.2.6", "3.3.7", "3.3.8"]);
    });
  });

  it("says what is not done yet: the recorded screen-reader test, and the app", () => {
    const text = [...intro, ...sections.flatMap((section) => section.blocks)]
      .map((block) => JSON.stringify(block))
      .join("\n");
    expect(text).toContain("inte testats av en person som använder skärmläsare");
    expect(text).toContain("ännu inte finns i App Store eller Google Play");
  });
});
