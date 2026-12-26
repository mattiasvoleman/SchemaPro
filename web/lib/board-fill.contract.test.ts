import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { brickRefOfKey, FILL_MOVABLE_REASONS, ASK_CANNOT_HOLD_REASONS, ASK_MAX_BRICKS, ASK_OUTCOMES, ASK_SECONDS, ASK_WARN_BRICKS, BOARD_FILL_ASK_BUSY, BOARD_FILL_ASK_CANNOT_HOLD, BOARD_FILL_ASK_ENGINE_FAULT, BOARD_FILL_ASK_TOO_MANY, BOARD_FILL_ASK_WEEK_REFUSED, BOARD_FILL_STALE, LUNCH_REFUSAL, FILL_LEFT_REASONS, FILL_MAX_BRICKS, FILL_STOPPING_RULES, FILL_MAY_MOVE_MAX, FILL_VERSION_NAME_MAX } from "./board-fill";
import sv from "../messages/sv.json";
import en from "../messages/en.json";

/*
 * LÄGG DET SOM GÅR: the web's mirror of the gateway's answer, held to the source (E7a, granskaren g519).
 *
 * lib/board-fill.ts says what src/board-fill/ answers, "ids only, the page finds the names": written by hand, and bound to the gateway by nothing. The
 * reasons a brick is left for are the part that is allowed to grow (NO_ROOM, the room that ran out and not the time, is decided), and a reason the dialog
 * has no sentence for was dropped from its list. The gateway's files are read as text, as suggestion-types.contract.test.ts reads its own: the web cannot
 * import them, and CI checks the whole repository out.
 *
 * What is compared: the reasons (the gateway's three and the two the service adds, against the web's list and the sentences of both languages), the
 * scopes the page asks for, the code of a stale proposal, and the fields of a brick, a laid brick and the proposal, each by name.
 */

const ROOT = join(__dirname, "..", "..");
const PLAN = readFileSync(join(ROOT, "src", "board-fill", "fill-plan.ts"), "utf8");
const SERVICE = readFileSync(join(ROOT, "src", "board-fill", "board-fill.service.ts"), "utf8");
const DTO = readFileSync(join(ROOT, "src", "board-fill", "dto", "fill.dto.ts"), "utf8");
const VERSIONS = readFileSync(join(ROOT, "src", "calendar", "schedule-versions.service.ts"), "utf8");
const VERSIONS_CONTROLLER = readFileSync(join(ROOT, "src", "calendar", "schedule-versions.controller.ts"), "utf8");
const MOVE = readFileSync(join(ROOT, "src", "board-fill", "fill-move.ts"), "utf8");
const BLOCKERS = readFileSync(join(ROOT, "src", "board-fill", "fill-blockers.ts"), "utf8");
const SWAP_TYPES = readFileSync(join(ROOT, "src", "swaps", "swap-types.ts"), "utf8");
const WEB = readFileSync(join(__dirname, "board-fill.ts"), "utf8");

/** The quoted names of a declaration, from `start` to the next semicolon: comments between the members are skipped. */
function quoted(source: string, start: RegExp): string[] {
  const from = source.search(start);
  if (from < 0) return [];
  const body = source.slice(from).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  return [...body.slice(0, body.indexOf(";")).matchAll(/'([A-Z_]+)'/g)].map((found) => found[1]!);
}

/** The fields of `export interface NAME ... { ... }`, by name (one line each; comments between are skipped). */
function fieldsOf(source: string, name: string): string[] {
  const body = new RegExp(`export interface ${name}(?: extends \\w+)? \\{\\n([\\s\\S]*?)\\n\\}`).exec(source)?.[1] ?? "";
  return body.split("\n").flatMap((line) => {
    const field = /^ {2}(\w+)\??: /.exec(line);
    return field ? [field[1]!] : [];
  });
}

const sorted = (names: readonly string[]) => [...names].sort();

describe("the rules that can shut a free time of a left brick (L2a)", () => {
  // The gateway's FillStoppingRule is every HardCode but CLASH (fill-blockers.ts): a rule added there is a word added here.
  const rules = quoted(SWAP_TYPES, /export type HardCode =/).filter((rule) => rule !== "CLASH");

  it("are the web's list, each with a word in both languages", () => {
    expect(BLOCKERS).toContain("export type FillStoppingRule = Exclude<HardCode, 'CLASH'>;");
    expect(rules).toEqual(expect.arrayContaining(["DAY_CAP", "FRAME", "LUNCH", "RAST"]));
    expect(sorted(FILL_STOPPING_RULES)).toEqual(sorted(rules));
    for (const messages of [sv, en]) for (const rule of rules) expect(Object.keys(messages.fillDialog.stoppingRules), `fillDialog.stoppingRules.${rule}`).toContain(rule);
  });
});

describe("what the gateway leaves a brick for", () => {
  const gateway = [...quoted(PLAN, /export type FillLeftReason =/), ...quoted(SERVICE, /export type FillLeftViewReason =/)];

  it("is read from the gateway's two declarations (the plan's three, and the service's two more)", () => {
    expect(gateway).toEqual(expect.arrayContaining(["BLOCK", "JUDGE", "NO_FREE_START", "NO_TEACHER", "TIME"]));
  });

  it("is the web's list, each with a sentence in both languages: a reason the gateway adds is a sentence added here", () => {
    const missing = gateway.filter((reason) => !(FILL_LEFT_REASONS as readonly string[]).includes(reason));
    expect(missing, `the gateway has ${missing.join(", ")} that web/lib/board-fill.ts (FILL_LEFT_REASONS) lacks: add it there, and give fillDialog.reasons a sentence for it in sv.json and en.json`).toEqual([]);
    expect(sorted(FILL_LEFT_REASONS)).toEqual(sorted(gateway));
    for (const messages of [sv, en]) {
      const sentences = Object.keys(messages.fillDialog.reasons);
      // TIME_TRIED is not a reason of the gateway: it is TIME for a brick that was tried (`tried`), said in words of its own.
      for (const reason of [...FILL_LEFT_REASONS, "TIME_TRIED", "OTHER"]) expect(sentences, `fillDialog.reasons.${reason}`).toContain(reason);
    }
  });
});

describe("what the page asks for and is answered", () => {
  it("asks only for scopes the gateway takes", () => {
    const gatewayScopes = [...DTO.matchAll(/export const FILL_SCOPES = \[([^\]]*)\]/g)].flatMap((found) => [...found[1]!.matchAll(/'([A-Z]+)'/g)].map((name) => name[1]!));
    const web = [...(/export type FillScope = ([^;]*);/.exec(WEB)?.[1] ?? "").matchAll(/"([A-Z]+)"/g)].map((name) => name[1]!);
    expect(web.length).toBeGreaterThan(0);
    expect(gatewayScopes).toEqual(expect.arrayContaining(web));
  });

  it("knows the code of a stale proposal by the gateway's own", () => {
    expect(SERVICE).toContain(`export const BOARD_FILL_STALE = '${BOARD_FILL_STALE}';`);
  });

  it("reads what stands in the way under the gateway's names, and the three things a lesson can hold", () => {
    for (const name of ["FillBlocker", "FillBlockedTime"]) expect(sorted(fieldsOf(WEB, name)), name).toEqual(sorted(fieldsOf(BLOCKERS, name)));
    expect(BLOCKERS).toContain("export type FillBlockerWhat = 'TEACHER' | 'ROOM' | 'CLASS';");
    expect(WEB).toContain('what: "TEACHER" | "ROOM" | "CLASS";');
    expect(MOVE).toContain("export const FILL_CHAIN_MOVES = 2;");
    expect(WEB).toContain("export const FILL_CHAIN_MOVES = 2;");
  });

  it("reads fields the gateway sends, with the names it sends them by", () => {
    for (const [web, gateway] of [["FillBrickView", "FillBrickView"], ["FillPlaced", "FillPlacedView"], ["FillLeft", "FillLeftView"], ["FillProposal", "FillProposal"], ["FillApplied", "FillApplyResult"], ["FillMoved", "FillMoved"]] as const) {
      const theirs = [...fieldsOf(gateway === "FillMoved" ? MOVE : SERVICE, gateway), ...(gateway === "FillPlacedView" || gateway === "FillLeftView" ? fieldsOf(SERVICE, "FillBrickView") : [])];
      const ours = fieldsOf(WEB, web);
      expect(ours.length, web).toBeGreaterThan(0);
      expect(theirs, `${web}: the page reads ${ours.filter((name) => !theirs.includes(name)).join(", ")} that ${gateway} does not send`).toEqual(expect.arrayContaining(ours));
    }
  });
});

describe("the most a proposal holds, which is the most Ta in lays (the protection of Ta in's time)", () => {
  it("is the gateway's number, and the page says it where the gateway's answer would", () => {
    expect(DTO).toContain(`export const FILL_MAX_BRICKS = ${FILL_MAX_BRICKS};`);
    expect(DTO).toContain(`export const FILL_MAX_MOVED = ${FILL_MAY_MOVE_MAX};`);
    for (const text of [sv.fillDialog.takeInLimit, sv.fillDialog.tooManyForTakeIn, en.fillDialog.takeInLimit, en.fillDialog.tooManyForTakeIn]) expect(text).toContain("{max}");
  });

  it("is what the time of a Ta in holds at the 20 ms every limit is to hold at: 1.4 s a write from 10 s, the ceiling 120 s, and 160 writes, bricks and moved lessons together, of the dearest kind", () => {
    expect(SERVICE).toContain("Math.min(FILL_APPLY_CEILING_MS, Math.max(15_000, 10_000 + lessons * 1_400))");
    expect(SERVICE).toContain("export const FILL_APPLY_CEILING_MS = 120_000;");
    const writes = Number(/export const FILL_MAX_WRITES = (\d+);/.exec(DTO)?.[1]);
    expect(writes).toBe(FILL_MAX_BRICKS);
    // The most writes against the ceiling, at the worst the measurement found since Väg A (13 statements a write and some 200 fixed at 20 ms, and 0.2 s of the gateway's own for a write).
    expect((200 + 14 * writes) * 0.02 + 0.2 * writes).toBeLessThan(120);
  });
});

describe("the choice \"får flytta\"", () => {
  it("asks for no more lessons moved than the gateway takes (FillMayMoveDto, FILL_MAX_MOVED), and for none the gateway would refuse as one request", () => {
    const most = /export const FILL_MAX_MOVED = (\d+);/.exec(DTO)?.[1];
    expect(most, "the gateway has no FILL_MAX_MOVED").toBeDefined();
    expect(FILL_MAY_MOVE_MAX).toBe(Number(most));
    expect(DTO).toMatch(/class FillMayMoveDto \{[\s\S]*?@Max\(FILL_MAX_MOVED\)\s*\n\s*max!: number;/);
  });

  it("sends the moves of a brick under the names the gateway reads them by", () => {
    const theirs = DTO.slice(DTO.indexOf("export class FillMoveDto"), DTO.indexOf("export class FillItemDto"));
    for (const field of ["lessonId", "dayOfWeek", "startTime", "roomId"]) expect(theirs, field).toMatch(new RegExp(`\\b${field}\\??!?:`));
  });
});

describe("what Ta in names its version, and what its Ångra restores", () => {
  it("names the version within what the gateway takes (FillApplyDto.versionName): a longer name is a 400 and nothing is written", () => {
    const cap = /@MaxLength\((\d+)\)\s*\n\s*versionName\?: string;/.exec(DTO)?.[1];
    expect(cap, "FillApplyDto.versionName has no @MaxLength").toBeDefined();
    expect(FILL_VERSION_NAME_MAX).toBeLessThanOrEqual(Number(cap));
  });

  it("restores through the route and reads the fields the gateway has: POST schedule-versions/:id/restore answers restoredLessons and safetyVersionId", () => {
    expect(VERSIONS_CONTROLLER).toMatch(/@Controller\('api\/v1\/schedule-versions'\)/);
    expect(VERSIONS_CONTROLLER).toMatch(/@Post\(':id\/restore'\)/);
    const theirs = fieldsOf(VERSIONS, "RestoreResult");
    const ours = fieldsOf(WEB, "FillUndone");
    expect(ours.length).toBeGreaterThan(0);
    expect(theirs, `the page reads ${ours.filter((name) => !theirs.includes(name)).join(", ")} that RestoreResult does not send`).toEqual(expect.arrayContaining(ours));
  });
});

describe("what Ta in says it did to the lessons: it locks them (g554 L-3)", () => {
  const TRAY = readFileSync(join(ROOT, "src", "board-tray", "board-tray.service.ts"), "utf8");
  const sentences = (messages: { fillDialog: { taken: string; takenMoved: string } }) => [messages.fillDialog.taken, messages.fillDialog.takenMoved];

  it("writes the brick, and the lesson it moved for it, locked: the sentence below says what the code does", () => {
    // The brick goes through writeBrick (the same write as Lägg), which sets isLocked: true on the create and on the update of a parked lesson ...
    expect(TRAY.match(/isLocked: true/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    // ... and the lesson moved for it is written with the same lock.
    expect(SERVICE).toMatch(/startTime: move\.startTime,[^}]*?isLocked: true/);
  });

  it("says in both languages that the lessons were locked, as Lägg says 'Lagd och låst', and not only that they were laid", () => {
    const [taken, takenMoved] = sentences(sv as never);
    for (const text of [taken, takenMoved]) expect(text, text).toMatch(/låste/);
    for (const text of sentences(en as never)) expect(text, text).toMatch(/locked/i);
    // The moved lesson is locked too, and the sentence says so of it: not "flyttade" alone.
    expect(takenMoved).toMatch(/flyttade och låste/);
    expect((en as { fillDialog: { takenMoved: string } }).fillDialog.takenMoved).toMatch(/moved and locked/);
  });

  it("says what the lock means for the next Generera, which is the reason the word is there", () => {
    for (const text of sentences(sv as never)) expect(text, text).toMatch(/Nästa Generera lägger inte om/);
    for (const text of sentences(en as never)) expect(text, text).toMatch(/The next Generera does not move/);
  });
});

describe("Det som blev över (E13 d): the reasons the page offers a box for are the ones \"får flytta\" makes room for", () => {
  const MOVE = readFileSync(join(ROOT, "src", "board-fill", "fill-move.ts"), "utf8");

  it("are the gateway's MOVABLE_REASONS, each a reason the page has a sentence for", () => {
    const theirs = [...(/export const MOVABLE_REASONS[^=]*=\s*new Set<[^>]*>\(\[([^\]]*)\]\)/.exec(MOVE)?.[1] ?? "").matchAll(/'([A-Z_]+)'/g)].map((found) => found[1]!);
    expect(theirs.length).toBeGreaterThan(0);
    expect(sorted([...FILL_MOVABLE_REASONS])).toEqual(sorted(theirs));
    for (const reason of FILL_MOVABLE_REASONS) expect(FILL_LEFT_REASONS).toContain(reason);
  });

  it("names a brick by the key the answer gives it, as the tray names it", () => {
    expect(brickRefOfKey("p1|t1|60|2")).toEqual({ postId: "p1", teacherId: "t1", minutes: 60, nth: 2 });
    expect(brickRefOfKey("p2|-|45|1")).toEqual({ postId: "p2", teacherId: null, minutes: 45, nth: 1 });
    for (const bad of ["", "p1", "p1|t1|60", "p1|t1|60|0", "p1|t1|x|1", "p1|t1|60|1|2", "|t1|60|1"]) expect(brickRefOfKey(bad), bad).toBeNull();
  });
});

describe("Lås upp omgången (E13): the web's mirror of the gateway's hand-over, held to the source", () => {
  const RELEASE = readFileSync(join(ROOT, "src", "board-fill", "fill-release.service.ts"), "utf8");
  const RELEASE_DTO = readFileSync(join(ROOT, "src", "board-fill", "dto", "fill-release.dto.ts"), "utf8");
  const CONTROLLER = readFileSync(join(ROOT, "src", "board-fill", "board-fill.controller.ts"), "utf8");

  it("asks the route the gateway has, and reads the fields it answers", () => {
    expect(CONTROLLER).toMatch(/@Controller\('api\/v1\/board-fill'\)/);
    expect(CONTROLLER).toMatch(/@Post\('release'\)/);
    const theirs = fieldsOf(RELEASE, "FillReleaseResult");
    const ours = fieldsOf(WEB, "FillReleased");
    expect(ours.length).toBeGreaterThan(0);
    expect(sorted(ours)).toEqual(sorted(theirs));
  });

  it("names the version within what the gateway takes, and sends no more lessons than it takes at once", () => {
    const cap = /@MaxLength\((\d+)\)\s*\n\s*versionName\?: string;/.exec(RELEASE_DTO)?.[1];
    expect(cap, "FillReleaseDto.versionName has no @MaxLength").toBeDefined();
    expect(FILL_VERSION_NAME_MAX).toBeLessThanOrEqual(Number(cap));
    // A Ta in lays at most FILL_MAX_BRICKS and moves at most FILL_MAX_MOVED: the lessons of one round are always within what a hand-over takes.
    const most = Number(/FILL_RELEASE_MAX_LESSONS = (\d+);/.exec(RELEASE_DTO)?.[1]);
    expect(most).toBeGreaterThanOrEqual(FILL_MAX_BRICKS + 30);
  });

  it("says the reasons a lesson is left as the gateway names them, and its two refusals have a sentence in both languages", () => {
    // The type and the rule that reads it are fill-release-kept.ts since E20 (the lists that offer the hand-over read the same rule); the service names them still.
    const KEPT = readFileSync(join(ROOT, "src", "board-fill", "fill-release-kept.ts"), "utf8");
    const reasons = [...(/export type ReleaseKeptReason = ([^;]*);/.exec(KEPT)?.[1] ?? "").matchAll(/'([A-Z_]+)'/g)].map((found) => found[1]!);
    expect(RELEASE).toContain("releaseKeptReason({ ...row, answersWithOthers:");
    expect(sorted(reasons)).toEqual(["CUT", "EXEMPT", "FROM_PLACEMENT", "OTHERS", "PARKED"]);
    // The one that has a sentence of the catalogue's; a lesson gone is said of the round by the dialog itself (handOverStale), since the Ta in's "proposal" is no word for it.
    for (const messages of [sv, en]) {
      expect(Object.keys(messages.common.codes)).toContain("BOARD_RELEASE_GENERATE_RUNNING");
      expect(messages.fillDialog.handOverStale).toMatch(/\S/);
    }
    expect(RELEASE).toContain("export const BOARD_RELEASE_GENERATE_RUNNING = 'BOARD_RELEASE_GENERATE_RUNNING';");
  });
});

describe("Fråga motorn (E7b): the web's mirror of the gateway's answer, held to the source", () => {
  const ASK = readFileSync(join(ROOT, "src", "board-fill", "ask-engine.service.ts"), "utf8");
  const ASK_PURE = readFileSync(join(ROOT, "src", "board-fill", "ask-engine.ts"), "utf8");

  it("has the numbers the gateway holds: a question is about no more than Ta in takes in, held bricks included, and the engine's seconds", () => {
    // A question's own number, never more than Ta in takes in.
    expect(ASK).toContain(`export const FILL_ASK_MAX_BRICKS = ${ASK_MAX_BRICKS};`);
    expect(ASK_MAX_BRICKS).toBeLessThanOrEqual(FILL_MAX_BRICKS);
    // The bricks held in the question count as the proposal does, and a list of more than a question holds is refused before a row is read (g697 L-6).
    expect(ASK).toContain("if (bricks.length > FILL_ASK_MAX_BRICKS) throw tooMany(bricks.length);");
    expect(ASK).toContain("if (dto.scope === 'BRICKS' && (dto.bricks?.length ?? 0) > FILL_ASK_MAX_BRICKS) throw tooMany(dto.bricks!.length);");
    expect(ASK).toContain(`export const FILL_ASK_SECONDS = ${ASK_SECONDS};`);
    expect(ASK_WARN_BRICKS).toBeLessThan(ASK_MAX_BRICKS);
  });

  it("names the outcomes and the refusals under the codes the gateway answers with", () => {
    expect(quoted(ASK_PURE, /export const ASK_OUTCOMES =/)).toEqual([...ASK_OUTCOMES]);
    for (const [name, value] of [
      ["BOARD_FILL_ASK_TOO_MANY", BOARD_FILL_ASK_TOO_MANY],
      ["BOARD_FILL_ASK_BUSY", BOARD_FILL_ASK_BUSY],
      ["BOARD_FILL_ASK_CANNOT_HOLD", BOARD_FILL_ASK_CANNOT_HOLD],
      ["BOARD_FILL_ASK_WEEK_REFUSED", BOARD_FILL_ASK_WEEK_REFUSED],
      ["BOARD_FILL_ASK_ENGINE_FAULT", BOARD_FILL_ASK_ENGINE_FAULT],
    ] as const) {
      expect(ASK, name).toContain(`export const ${name} = '${value}';`);
    }
  });

  it("reads the fields the gateway sends: the answer, the proof's lesson in the way and what the judge refused, each by name", () => {
    for (const [gateway, web] of [
      ["AskEngineAnswer", "AskAnswer"],
      ["BlockerView", "AskBlocker"],
    ] as const) {
      const theirs = fieldsOf(ASK, gateway);
      const ours = fieldsOf(WEB, web);
      expect(ours.length, web).toBeGreaterThan(0);
      expect(theirs, `${web} reads ${ours.filter((name) => !theirs.includes(name)).join(", ")} that ${gateway} does not send`).toEqual(expect.arrayContaining(ours));
    }
  });

  it("reads the reasons and the figures the gateway gives a no and a kept lesson under: each reason it has a sentence for is one the gateway says, and `fixed` and `fixedBy` are in its stats", () => {
    for (const reason of ASK_CANNOT_HOLD_REASONS) expect(ASK, reason).toContain(`reason: '${reason}'`);
    expect(ASK).toContain("fixed: number; fixedBy: Record<string, number>");
    expect(ASK).toContain(`refusal: '${LUNCH_REFUSAL}'`);
    // The params the dialog's sentences take are the gateway's own flat names.
    for (const name of ["className", "dayOfWeek", "named", "lessons"]) expect(ASK, name).toMatch(new RegExp(`\\b${name}\\b`));
  });

  it("sends the question under the names the gateway reads it by: the scope as propose takes it, and `hold` with a brick's key, day, start and room", () => {
    const dto = readFileSync(join(ROOT, "src", "board-fill", "dto", "fill.dto.ts"), "utf8");
    const hold = dto.slice(dto.indexOf("export class AskHoldDto"), dto.indexOf("export class AskEngineDto"));
    for (const field of ["key", "dayOfWeek", "startTime", "roomId"]) expect(hold, field).toMatch(new RegExp(`\\b${field}\\??!?:`));
    expect(dto).toMatch(/export class AskEngineDto extends FillProposeDto \{[\s\S]*?hold\?: AskHoldDto\[\];/);
    expect(sorted(fieldsOf(WEB, "AskHold"))).toEqual(sorted(["key", "dayOfWeek", "startTime", "roomId"]));
    // A held brick is held where a proposal put it, in the grundschema that proposal read: the question says which, and the gateway reads it by this name (g570).
    expect(fieldsOf(WEB, "AskRequest")).toContain("basis");
    expect(dto).toMatch(/export class AskEngineDto extends FillProposeDto \{[\s\S]*?basis\?: string;/);
    // The lines of the proof that are no lesson are read by their own name too: the dialog says them in the engine's sentences.
    expect(fieldsOf(WEB, "AskAnswer")).toContain("conflicts");
    expect(fieldsOf(ASK, "AskEngineAnswer")).toContain("conflicts");
  });
});
