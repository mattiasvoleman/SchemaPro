// A step handed to the undo history after its write has been answered (`history.push`) is a step that Ctrl+Z does not know of while the answer is on its way: the undo then takes back the change BEFORE it. A write goes through `history.write`, which hands the step over inside it. This is the list of what does not, and why.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { useLunchEdits } from "../app/[locale]/(app)/admin/timetable/use-lunch-edits";
import type { useUndoableEdits } from "../app/[locale]/(app)/admin/timetable/use-undoable-edits";
import type { HistoryListProps } from "../components/schedule/history-list";
import type { SelectionBarProps } from "../components/schedule/selection-bar";

const WEB = join(__dirname, "..");

/** The files that hand a step to the history outside a write, each with the reason it may. */
const PUSHES: Record<string, string> = {
  "lib/placement-write.ts": "Placeringar saves one change at a time: its page answers an undo pressed meanwhile with waitSaving, and takes nothing back",
};

/** The files that make a history. A file that is given one by its props can only use what its type says (below); a file that makes one can reach `push`. */
const MAKERS: Record<string, string> = {
  "app/[locale]/(app)/admin/timetable/page.tsx": "the page of the grundschema: hands `write` and `clear` on, and no `push`",
  "lib/placement-write.ts": "see PUSHES",
  "lib/use-schedule-history.ts": "the hook itself",
};

/**
 * Where `push` of a history is reached, in every spelling a text can have: `history.push(`, `history.current.push(`, `history?.push(`, `history!.push(`, `history["push"](`, `history.push.call(`, `onStep={history.push}`,
 * `{ push } = history`, `{ push } = useScheduleHistory()`, `{ push } = props.scheduleHistory` and a parameter `({ push }: ScheduleHistory)`. And not the browser's own `history.pushState` or `router.push`.
 * What a text cannot see (`const h = history; h.push(`) is shut by the types: a component that is given a history is given `Pick<ScheduleHistory, "write" | …>` (the last test).
 */
const PUSH = new RegExp(
  [
    String.raw`\bhistory\s*[!?]?(?:\s*\.\s*current)?\s*[!?]?\s*(?:\??\.\s*push\b|\[\s*["'\x60]push["'\x60]\s*\])`,
    String.raw`\{[^{}]*\bpush\b[^{}]*\}\s*[:=]\s*[^;\n]*[hH]istory`,
  ].join("|"),
);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec|fixture)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("what hands a step to the undo history outside a write", () => {
  const where = (re: RegExp) =>
    ["app", "components", "lib"]
      .flatMap((dir) => sources(join(WEB, dir)))
      .filter((path) => re.test(readFileSync(path, "utf8")))
      .map((path) => relative(WEB, path).split(sep).join("/"))
      .sort();

  it("is what the list says, each with its reason", () => {
    expect(where(PUSH)).toEqual(Object.keys(PUSHES).sort());
  });

  it("is found in every form it is written in, and the browser's history is not taken for it", () => {
    for (const text of [
      "history.push({",
      "acts.current.history.push({",
      "history.current.push(step)",
      "const { push, clear } = history;",
      "const { push } = actions.history;",
      "history?.push(entry)",
      "history!.push(entry)",
      "history\n  .push(entry)",
      'history["push"](entry)',
      "history['push'](entry)",
      "const p = history.push; p(entry)",
      "history.push.call(history, entry)",
      "const add = history.push.bind(history)",
      "onStep={history.push}",
      "const { push } = useScheduleHistory();",
      "const { push: add } = useScheduleHistory();",
      "const { push } = props.scheduleHistory",
      "function put({ push }: ScheduleHistory) { push(entry) }",
    ]) {
      expect(PUSH.test(text), text).toBe(true);
    }
    for (const text of ["window.history.pushState(null, \"\")", "router.push(\"/\")", "const { push } = router", "await history.write(async (push) => {", "const { undo, redo } = history;", "history.pushState({}, '')"]) {
      expect(PUSH.test(text), text).toBe(false);
    }
  });

  it("is only reachable where a history is made: the others are given one that cannot push", () => {
    expect(where(/\buseScheduleHistory\s*\(/)).toEqual(Object.keys(MAKERS).sort());
  });

  it("is not in the type of what the components that only write with a history are given", () => {
    expectTypeOf<SelectionBarProps["history"]>().not.toHaveProperty("push");
    expectTypeOf<HistoryListProps["history"]>().not.toHaveProperty("push");
    expectTypeOf<Parameters<typeof useUndoableEdits>[0]["history"]>().not.toHaveProperty("push");
    expectTypeOf<Parameters<typeof useLunchEdits>[0]["history"]>().not.toHaveProperty("push");
  });
});
