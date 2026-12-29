import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import { FILL_MAY_MOVE_DEFAULT, FILL_MAY_MOVE_MAX } from "@/lib/board-fill";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3, Lägg det som går) after #546, which gives the schemaläggare the choice "Får lektioner som redan ligger flyttas?" (g540b). Before it the manual could say that
 * nothing that stands is moved; with it, six sentences are another thing, and the dialog has lines the manual had no reason to quote. Each is held to the dialog's own sentence (messages/sv.json,
 * formatted as the page formats it), to the constant it names (the page's own, imported) or to the line of the source it describes.
 */
const ROOT = join(__dirname, "..", "..");
const MANUAL = readFileSync(join(ROOT, "docs", "manual", "anvandarmanual.html"), "utf8")
  .replace(/<[^>]+>/g, "")
  .replace(/\s+/g, " ");
const read = (...path: string[]): string => readFileSync(join(ROOT, ...path), "utf8");
const DIALOG = read("web", "components", "schedule", "fill-dialog.tsx");
const SERVICE = read("src", "board-fill", "board-fill.service.ts");
const MOVE = read("src", "board-fill", "fill-move.ts");
const PLAN = read("src", "board-fill", "fill-plan.ts");
const DTO = read("src", "board-fill", "dto", "fill.dto.ts");
const dialog = createTranslator({ locale: "sv", messages: sv, namespace: "fillDialog" }) as unknown as (key: string, values?: Record<string, string | number>) => string;
/** The line the manual quotes: the page's sentence with N for the count. */
const withN = (line: string, count: number): string => `N${line.slice(String(count).length)}`;

describe("anvandarmanual 5.3, Lägg det som går: the choice to move lessons that stand", () => {
  it("names the box and the cap as the dialog does, with the numbers the page and the gateway hold", () => {
    expect(MANUAL).toContain(sv.fillDialog.mayMove);
    expect(MANUAL).toContain(sv.fillDialog.mayMoveMax);
    expect(MANUAL).toContain(`${FILL_MAY_MOVE_DEFAULT} från början, ett heltal från 1 till ${FILL_MAY_MOVE_MAX}`);
    expect(DTO).toContain(`export const FILL_MAX_MOVED = ${FILL_MAY_MOVE_MAX};`);
    expect(MOVE).toContain("export const FILL_CHAIN_MOVES = 2;");
    expect(MANUAL).toContain("och för en bricka flyttas högst två lektioner");
    expect(MANUAL).toContain("i en kedja av högst två lektioner");
  });

  it("says that it is off at the start, and that nothing that stands is moved without it, as the dialog's own line does", () => {
    expect(DIALOG).toContain("const [mayMove, setMayMove] = useState(false);");
    expect(sv.fillDialog.mayMoveHint).toContain("Av: ingenting som ligger flyttas.");
    expect(MANUAL).toContain("Rutan under valen är avslagen från början.");
    expect(MANUAL).toContain("och ingenting som redan ligger flyttas, om du inte själv väljer det");
    expect(MANUAL).not.toContain("ingenting som redan ligger flyttas. Rektor");
  });

  it("says which bricks it is tried for, in the dialog's words for their reasons, and that it comes last", () => {
    expect(MOVE).toContain("new Set<FillLeft['reason']>(['NO_FREE_START', 'NO_ROOM', 'JUDGE'])");
    expect(sv.fillDialog.reasons.NO_FREE_START).toContain("ingen ledig tid");
    expect(sv.fillDialog.reasons.NO_ROOM).toContain("ingen ledig sal");
    expect(sv.fillDialog.reasons.JUDGE).toContain("inga tider som kontrollen släppte igenom");
    expect(MANUAL).toContain("de brickor som blev över av skälen ingen ledig tid, ingen ledig sal och inga tider som kontrollen släppte igenom");
    expect(SERVICE.indexOf("await planSingles(")).toBeGreaterThan(-1);
    expect(SERVICE.indexOf("await fillByMoving(")).toBeGreaterThan(SERVICE.indexOf("await planSingles("));
  });

  it("says which lessons are never moved, as Ta in refuses them, and that a lesson that is moved is locked, as a hand edit locks it", () => {
    expect(SERVICE).toContain("row.isLocked || row.isParked || row.fromPlacement || row.exemptFrom.length > 0");
    expect(SERVICE).toMatch(/updateIn\([^;]*isLocked: true, \.\.\.\(move\.roomId/);
    expect(MOVE).toContain("moving.members.length === 1");
    expect(MOVE).toContain("export const FILL_CHAIN_DEPTH = 2;");
    expect(MOVE).toContain("depth: FILL_CHAIN_DEPTH,");
    expect(MANUAL).toContain("en låst lektion flyttas aldrig, inte heller en som Generera lagt från en förläggning (4.2), en med undantag (Lägg ändå, nedan) eller en som ligger tillsammans med andra");
    // A chain lands on a place the other moved lesson leaves, and is written after it; a ring has no order and is never proposed.
    expect(MOVE).toContain("const order = writeOrder(proposal, lesson.id, roomWorld.landingsClash);");
    expect(MANUAL).toContain("En lektion flyttas en gång: till en ledig plats, eller till platsen som den andra flyttade lektionen lämnar, och då skrivs den andra lektionens flytt först. Två lektioner byter aldrig plats med varandra.");
    expect(MANUAL).toContain("och en lektion som flyttas blir låst, som när du flyttar den själv");
  });

  it("says the lessons that are moved are written before the brick, and that Ta in refuses when one of them has been locked meanwhile", () => {
    const applyIn = SERVICE.slice(SERVICE.indexOf("private applyIn("));
    expect(applyIn.indexOf("this.masters.updateIn(")).toBeGreaterThan(-1);
    expect(applyIn.indexOf("this.tray.writeBrick(")).toBeGreaterThan(applyIn.indexOf("this.masters.updateIn("));
    expect(MANUAL).toContain("skrivs de först, en i taget och före brickan de flyttades för");
    expect(MANUAL).toContain("Samma besked får du om en lektion som skulle flyttas under tiden har blivit låst, parkerats eller fått ett undantag.");
  });
});

describe("anvandarmanual 5.3, Lägg det som går: what the dialog says when lessons are moved", () => {
  it("quotes the answer, the list, the lines under Blev över, and the message after Ta in and after Ångra", () => {
    expect(MANUAL).toContain(dialog("resultMoved", { laid: 31, asked: 36, moved: 2 }));
    expect(MANUAL).toContain(dialog("showMoved", { count: 2 }));
    expect(sv.fillDialog.movedLineRoom.endsWith(", i en annan sal")).toBe(true);
    expect(MANUAL).toContain("i en annan sal");
    expect(sv.fillLayer.movedHere).toBe("{lesson} flyttas hit {from}");
    expect(MANUAL).toContain("flyttas hit");
    expect(MANUAL).toContain(dialog("moveNoWay", { max: FILL_MAY_MOVE_DEFAULT }));
    expect(MANUAL).toContain(dialog("moveCapReached", { max: FILL_MAY_MOVE_DEFAULT }));
    expect(MANUAL).toContain(dialog("taken", { count: 31 }));
    expect(MANUAL).toContain(dialog("takenMoved", { count: 31, moved: 2 }));
    expect(MANUAL).toContain(dialog("undoneWithMoves", { count: 31, moved: 2 }).split(" Schemat är som före")[0]!);
  });

  it("says what stands in the way of a left brick, and quotes the sentence that offers to unlock the rounds (E15)", () => {
    expect(MANUAL).toContain("I vägen:");
    expect(dialog("inTheWay", { times: "x" })).toBe("I vägen: x");
    expect(MANUAL).toContain(dialog("lockedAllInTheWay", { rounds: 1 }));
    expect(MANUAL).toContain("Tider som en regel stänger, till exempel ramtiden eller lärarens spärrade tid, står inte med.");
    expect(read("src", "board-fill", "fill-blockers.ts")).toContain("if (way.closed || way.lessons.length === 0) continue;");
    expect(read("src", "board-fill", "fill-blockers.ts")).toContain("export const FILL_BLOCKED_TIMES = 2;");
    expect(MANUAL).toContain("de två tider där färst står i vägen");
  });

  it("quotes the row for a brick that was tried and cut off by the time, with N for the count, and says what the row before it says of a brick not begun", () => {
    expect(SERVICE).toContain("entry.reason === 'TIME' && entry.freeStarts >= 0 ? { tried: true } : {}");
    expect(MANUAL).toContain(withN(dialog("reasons.TIME_TRIED", { count: 3 }), 3));
    expect(MANUAL).toContain("Förslagets tid tog slut innan brickan kom i tur.");
  });

  it("says that the second round gives up after eight bricks in a row that the judge let none of through, as the planner's patience does", () => {
    expect(PLAN).toContain("options.secondRoundPatience ?? 8");
    expect(PLAN).toContain("fruitless = 0;");
    expect(MANUAL).toContain("när åtta brickor i rad har prövats på allt de kunde och kontrollen inte släppt igenom någon av dem");
    expect(MANUAL).toContain("En bricka som läggs börjar om räkningen.");
    // The same patience for one teacher and the co-teacher a brick has (g546 L-3, g567): three bricks in a row of the same people, and the bricks with no teacher have none to give up on.
    expect(PLAN).toContain("brick.lesson.teacherId === null ? null : `${brick.lesson.teacherId}|${brick.lesson.coTeacherId ?? '-'}`");
    expect(PLAN).toContain("options.secondRoundTeacherPatience ?? 3");
    expect(PLAN).toContain("if (teacher !== null && (teacherFruitless.get(teacher) ?? 0) >= teacherPatience) continue;");
    expect(MANUAL).toContain("när tre brickor i rad med samma lärare, och samma medlärare om de har en, har prövats på allt de kunde utan att kontrollen släppt igenom någon, frågar förslaget inte om fler tider för de andra brickorna med samma lärare och medlärare");
  });

  it("says of the published lessons that a moved lesson takes its rows with it and tells the families, as a move by hand does", () => {
    expect(SERVICE).toContain("this.masters.updateIn(");
    expect(MANUAL).toContain("beror på brickan och på vad förslaget flyttar");
    expect(MANUAL).toContain("En lektion som förslaget flyttar för att få plats åt en bricka flyttas som vid en flytt för hand: dess publicerade lektioner följer med");
  });

  it("says that the long form of the status line is for the year the dialog stands on, as the page checks it", () => {
    expect(DIALOG).toContain("reach.academicYearId === yearId");
    expect(MANUAL).toMatch(/och har en publicerad period[^.]*? för det läsår du har öppet står i stället Ångrar påfyllningen\./);
  });
});
