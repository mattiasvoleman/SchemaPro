// A step back or forward is a change like any other: what its write is told (a class left without its lunch break) is said by the history (use-schedule-history.ts `told`), which can only say what the
// step hands back. So every step of the history is listed here with what its undo and its redo hand back. A step that stops handing back its write's answer, or a new one, changes the list, and the
// line says why it is right that nothing is said. The Ångra of a mass change, of a swap and of a restore are no steps of the history: their own tests hold them (mass-edit-dialog.test.tsx,
// swap-dialog.test.tsx, versions-dialog.restore.test.tsx).

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useScheduleHistory } from "./use-schedule-history";

const WEB = join(__dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec|fixture)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = () => ["app", "components", "lib"].flatMap((dir) => sources(join(WEB, dir)));
/** The files whose text has every one of these words: parsing is the dear part, and the whole suite runs this beside nine hundred files. */
const filesWith = (...words: string[]) => files().filter((path) => ((text) => words.every((word) => text.includes(word)))(readFileSync(path, "utf8")));
const parsed = (path: string) => ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const nameOf = (path: string) => relative(WEB, path).split(sep).join("/");

/** Whether a step's function hands a value back: "answers", "silent" (it returns nothing), or "made" (the property is no function written here). */
function handsBack(value: ts.Expression): "answers" | "silent" | "made" {
  if (!ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) return "made";
  if (!ts.isBlock(value.body)) return ts.isVoidExpression(value.body) ? "silent" : "answers";
  let returned = false;
  const look = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) returned = true;
    ts.forEachChild(node, look);
  };
  look(value.body);
  return returned ? "answers" : "silent";
}

/** The steps of the history a file writes: an object with an `undo` and a `redo`, named by its `label`. */
function stepsOf(path: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const property = (name: string) => node.properties.find((each) => each.name?.getText() === name);
      const [undo, redo, label] = [property("undo"), property("redo"), property("label")];
      // A step has a label (HistoryEntry): an object with only `undo` and `redo` is the keyboard's handle on a history, not a step of one.
      if (label && undo && redo && ts.isPropertyAssignment(undo) && ts.isPropertyAssignment(redo)) {
        const said = ts.isPropertyAssignment(label) && ts.isStringLiteral(label.initializer) ? label.initializer.text : "(variable)";
        found.push(`${nameOf(path)} ${said}: undo ${handsBack(undo.initializer)}, redo ${handsBack(redo.initializer)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed(path));
  return found;
}

describe("what every step of the undo history hands back to be said", () => {
  it("is the list: a step that answers nothing says why, and a new step is added here", () => {
    expect(filesWith("undo", "redo", "label").flatMap(stepsOf).sort()).toEqual(
      [
        // A change from a week hands back the change on the part; the two halves put together or cut again move nothing, and neither write answers warnings.
        "app/[locale]/(app)/admin/timetable/split-save.ts split: undo answers, redo answers",
        "app/[locale]/(app)/admin/timetable/split-save.ts merge: undo silent, redo silent",
        // A meal is no lesson: the lunch routes answer no warnings.
        "app/[locale]/(app)/admin/timetable/use-lunch-edits.ts lunch: undo silent, redo silent",
        "app/[locale]/(app)/admin/timetable/use-lunch-edits.ts lunch: undo silent, redo silent",
        "app/[locale]/(app)/admin/timetable/use-lunch-edits.ts lunch: undo silent, redo silent",
        // Removing frees time and takes no break: the undo of a create and the redo of a delete are removals.
        "app/[locale]/(app)/admin/timetable/use-undoable-edits.ts create: undo silent, redo answers",
        "app/[locale]/(app)/admin/timetable/use-undoable-edits.ts delete: undo answers, redo silent",
        // A parked lesson is removed and put back by the bulk routes, as the selection's are: the same answers.
        "app/[locale]/(app)/admin/timetable/use-undoable-edits.ts delete: undo answers, redo silent",
        "app/[locale]/(app)/admin/timetable/use-undoable-edits.ts update: undo answers, redo answers",
        "components/schedule/block-cards.tsx block-move: undo answers, redo answers",
        "components/schedule/block-cards.tsx block-split: undo answers, redo answers",
        // A lock moves nothing.
        "components/schedule/block-cards.tsx block-lock: undo silent, redo silent",
        "components/schedule/selection-bar.tsx bulk-delete: undo answers, redo silent",
        // Placeringar's steps write the timplan's förläggningar, no lesson (lib/placement-write.ts `step`).
        "lib/placement-write.ts (variable): undo made, redo made",
        "lib/placement-write.ts (variable): undo made, redo made",
      ].sort(),
    );
  });

  it("is said by a history that is given someone to say it: every page whose steps write lessons gives it", () => {
    const calls: string[] = [];
    for (const path of filesWith("useScheduleHistory(")) {
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && node.expression.getText() === "useScheduleHistory") calls.push(`${nameOf(path)} ${node.arguments.length > 0 ? "says" : "says nothing"}`);
        ts.forEachChild(node, visit);
      };
      visit(parsed(path));
    }
    expect(calls.sort()).toEqual(["app/[locale]/(app)/admin/timetable/page.tsx says", "lib/placement-write.ts says nothing"]);
  });

  it("gets the warnings of an undo and of a redo, and nothing of a step that answers none", async () => {
    const warning = { code: "LUNCH_BREAK_TAKEN", params: { className: "7A" } };
    const told = vi.fn();
    const { result } = renderHook(() => useScheduleHistory(told));
    act(() => result.current.push({ label: "update", undo: async () => ({ warnings: [warning] }), redo: async () => ({ warnings: [warning, warning] }) }));
    act(() => result.current.push({ label: "quiet", undo: async () => ({}), redo: async () => undefined }));
    await act(async () => void (await result.current.undo()));
    await act(async () => void (await result.current.redo()));
    expect(told).not.toHaveBeenCalled();
    await act(async () => void (await result.current.undo()));
    await act(async () => void (await result.current.undo()));
    await act(async () => void (await result.current.redo()));
    expect(told.mock.calls).toEqual([[[warning]], [[warning, warning]]]);
  });
});
