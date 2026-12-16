import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import { ASK_MAX_BRICKS, ASK_SECONDS, ASK_WARN_BRICKS, FILL_MAX_BRICKS } from "@/lib/board-fill";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Fråga motorn: hela urvalet som en fråga) held to what says it: the dialog's own sentences (messages/sv.json, formatted as the page formats them), the numbers the page
 * and the gateway hold (imported, and read from the gateway's source), and what the code does with the answers. A claim about the gateway is a line of the gateway, read as text.
 */
const ROOT = join(__dirname, "..", "..");
const read = (...path: string[]): string => readFileSync(join(ROOT, ...path), "utf8");
const FULL = read("docs", "manual", "anvandarmanual.html").replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const FROM = FULL.indexOf("Fråga motorn: hela urvalet som en fråga");
const SECTION = FULL.slice(FROM, FULL.indexOf("Byten och bytkedjor", FROM));
const SERVICE = read("src", "board-fill", "ask-engine.service.ts");
const DIALOG = read("web", "components", "schedule", "fill-dialog.tsx");
const dialog = createTranslator({ locale: "sv", messages: sv, namespace: "fillDialog" }) as unknown as (key: string, values?: Record<string, string | number>) => string;

describe("anvandarmanual 5.3, Fråga motorn", () => {
  it("has its section after Lägg det som går and before the swaps", () => {
    expect(SECTION.length).toBeGreaterThan(1500);
    expect(FULL.indexOf("Fråga motorn: hela urvalet som en fråga")).toBeGreaterThan(FULL.indexOf("Lägg det som går"));
  });

  it("names the button and quotes the three answers and the question about what was left over, as the dialog says them", () => {
    expect(SECTION).toContain(sv.fillDialog.ask);
    expect(SECTION).toContain(dialog("engineLaid", { laid: 3 }));
    expect(SECTION).toContain(dialog("engineImpossible", { count: 1 }));
    expect(SECTION).toContain(sv.fillDialog.engineInTheWay);
    expect(SECTION).toContain(sv.fillDialog.engineProofLines);
    // A lesson the proof names is one that stands unlocked (a locked one is kept as a lock and is not named), so "lås upp" is no advice about it.
    expect(SECTION).toContain("flytta en av lektionerna i vägen och fråga igen");
    expect(SECTION).not.toContain("lås upp en av lektionerna");
    expect(SECTION).toContain(dialog("engineUndecided", { seconds: ASK_SECONDS }));
    expect(SECTION).toContain(sv.fillDialog.askLeftOver);
  });

  it("quotes what a refused question says, in the dialog's words", () => {
    expect(SECTION).toContain(sv.fillDialog.errors.askBusyGenerate);
    expect(SECTION).toContain(dialog("engineKept", { count: 3 }));
    expect(SECTION).toContain(dialog("errors.askCannotHold", { reason: "LUNCH", lessons: 1, className: "7A", day: "Måndag", named: "Matematik 7A 12:00–12:30", refusal: "" }));
    expect(SECTION).toContain("Generera lägger inte om veckan så länge det är så");
    // The stale answer is the one Ta in gives: the manual quotes its two first sentences.
    expect(sv.fillDialog.errors.stale).toContain("Schemat har ändrats sedan förslaget gjordes. Ingenting skrevs.");
    expect(SECTION).toContain("Schemat har ändrats sedan förslaget gjordes. Ingenting skrevs.");
  });

  it("says the numbers the page and the gateway hold: twenty seconds, thirty bricks before the warning, and at most what Ta in takes in", () => {
    // A question's own number, never more than Ta in takes in.
    expect(SERVICE).toContain(`export const FILL_ASK_MAX_BRICKS = ${ASK_MAX_BRICKS};`);
    expect(ASK_MAX_BRICKS).toBeLessThanOrEqual(FILL_MAX_BRICKS);
    expect(read("src", "board-fill", "dto", "fill.dto.ts")).toContain(`export const FILL_MAX_BRICKS = ${FILL_MAX_BRICKS};`);
    expect(SERVICE).toContain(`export const FILL_ASK_SECONDS = ${ASK_SECONDS};`);
    expect(SECTION).toContain(`högst ${ASK_SECONDS} sekunder`);
    expect(SECTION).toContain(`fler än ${ASK_WARN_BRICKS} brickor`);
    expect(SECTION).toContain(`Fler än ${ASK_MAX_BRICKS} brickor går inte att fråga om`);
  });

  it("says what the gateway does: it moves nothing, writes nothing, holds no lock, asks one question at a time and none while Generera runs", () => {
    expect(SERVICE).toContain("No lesson that stands was moved, and none is written");
    expect(SERVICE).toContain("reason: 'GENERATE'");
    expect(SERVICE).toContain("reason: 'ANOTHER_QUESTION'");
    expect(SERVICE).toContain("private readonly asking = new Map<string, Question>();");
    expect(SECTION).toContain("Den flyttar ingen lektion och skriver ingenting.");
    expect(SECTION).toContain("håller inget lås i schemat medan motorn räknar");
  });

  it("says that Avbryt, or closing the dialog, lets the question go and stops the engine, as the dialog, the gateway and the engine do (g711 M1)", () => {
    // Closing the dialog while no write is on its way discards (and so lets the question go); while one is, it stays, and Escape during a run of passes is Avbryt (g769b L4).
    expect(DIALOG).toContain('if (phase === "taking") {');
    expect(DIALOG).toContain("if (passing !== null) stopPasses();");
    expect(DIALOG).toMatch(/discard\(\);\s+onClose\(\);/);
    expect(DIALOG).toContain("asking.current?.abort();");
    // The gateway: the caller's close is a signal, Avbryt's own call names the question, either lets go of the school's question, and the call to the engine carries the signal.
    const controller = read("src", "board-fill", "board-fill.controller.ts");
    expect(controller).toContain("@ClientGone() gone: AbortSignal");
    expect(controller).toContain("@Delete('ask-engine/:askId')");
    expect(DIALOG).toContain("if (id !== null) void cancelAsk(id);");
    expect(SERVICE).toContain("mine.left.signal.addEventListener('abort', letGo, { once: true });");
    expect(SERVICE).toContain("gone?.addEventListener('abort', closed, { once: true });");
    expect(SERVICE).toContain("held.left.abort('cancel');");
    expect(SERVICE).toContain("timeoutMs: FILL_ASK_WAIT_MS, signal: gone });");
    // The engine: a closed call stops the search.
    expect(read("optimization-engine", "app", "api", "v1", "optimize.py")).toContain("cancel.cancel()");
    expect(SECTION).toContain("Avbryt under frågan släpper den: ingenting skrivs, motorn slutar räkna och du kan fråga igen direkt.");
    expect(SECTION).toContain("Detsamma händer om du stänger dialogen eller lämnar sidan medan motorn räknar.");
    expect(SECTION).not.toContain("motorn räknar klart");
    // The dialog says the same while the question runs.
    expect(DIALOG).toContain('phase === "engine" ? t("askingHint")');
    expect(sv.fillDialog.askingHint).toBe("Avbryt släpper frågan: ingenting skrivs, motorn slutar räkna och du kan fråga igen direkt.");
  });

  it("offers the question about only what was left over after 'hann inte avgöra' and after a proposal that left something, and holds what the fill laid", () => {
    expect(DIALOG).toContain('shown?.outcome === "UNDECIDED"');
    expect(DIALOG).toContain("hold: held.placed.map(");
    expect(SECTION).toContain("förslaget lägger det det kan, det hålls där det ligger, och motorn frågas bara om resten");
  });
});
