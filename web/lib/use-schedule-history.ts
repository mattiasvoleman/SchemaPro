"use client";

// Client-side undo/redo command stack for timetable editing.
//
// Every edit is registered as a pair of async inverse operations. Undo/redo
// replays them through the normal gateway mutations, so server-side conflict
// validation and the audit trail still apply to every step.
//
// Created lessons get fresh ids when an undone creation is redone; the
// `IdRef` indirection keeps later entries in the chain pointing at the
// current id.

import { useCallback, useEffect, useRef, useState } from "react";
import type { StaffingWarning } from "@/lib/types";

/**
 * What a step was about, as data: the list of the session's steps says it in words (components/schedule/versions-dialog.tsx, which is fetched the first time
 * Versioner is pressed), so the words are not in the code of the page. A step without it is named by its label.
 */
export type HistoryMeta =
  | { what: "update"; lesson: HistoryLesson; patch: object }
  | { what: "create" | "delete"; lesson: HistoryLesson }
  | { what: "bulk-delete"; count: number }
  | { what: "block-move"; name: string; dayOfWeek: number; startTime: string; endTime: string }
  | { what: "block-lock"; name: string; locked: boolean }
  /** Ändra från vecka N (E6-3): the Monday the change applies from, and the two halves put together again. */
  | { what: "split"; lesson: HistoryLesson; from: string; to?: string }
  /** A block's card cut and moved in a period (E6-5): the Mondays of its first and last week. */
  | { what: "block-split"; name: string; from: string; to: string }
  | { what: "merge"; lesson: HistoryLesson }
  | { what: "lunch"; kind: "place" | "move" | "remove"; dayOfWeek: number; startTime: string };

/** The lesson a step is about: what names it ("Matematik 7A"). */
export interface HistoryLesson {
  subjectId: string;
  studentGroupId: string;
  extraGroupIds?: readonly string[];
  /** Where it stood, which a change that names only a clock is about. */
  dayOfWeek?: number;
  startTime?: string;
  endTime?: string;
  /** What the lesson held of the fields a save can change (a step is given the lesson as it stood), so that the list says only what the step changed. */
  roomId?: string | null;
  teacherId?: string | null;
  isLocked?: boolean;
  isParked?: boolean;
  recurrence?: string;
  startDate?: string | null;
  endDate?: string | null;
}

/**
 * What a step back or forward was told by its writes (a class left without its lunch break, a post's limit). A step hands back the answer of its write and the history says it (`told`), so that
 * no step has to remember to: a step back is a change like any other.
 */
export type StepAnswer = { warnings?: readonly StaffingWarning[] } | null | undefined | void;

/** Mutable holder so undo/redo closures survive id changes across recreates. */
export interface IdRef {
  id: string;
}

export interface HistoryEntry {
  /** When the write this step is of began, in the order of this history's presses: where it stands among the steps (set by the history, not by the one who pushes it). */
  begunAt?: number;
  /** Short human label, e.g. "move", "create" — used in toasts. */
  label: string;
  /** What the step was about, for the list of the session's steps (E9). */
  meta?: HistoryMeta;
  /** When it was taken (`push` says it): the list shows the clock. */
  at?: number;
  undo: () => Promise<StepAnswer>;
  redo: () => Promise<StepAnswer>;
  /**
   * Whether an error of `undo` is the gateway's final no (the judge refused to put the lesson back, E1): then the step is dropped, stays
   * as it is and cannot be redone, and the next undo takes the step before it. Left on top, a refusal that is the same every time would
   * shut every older step behind it. Absent, or false for the error (the network, a 5xx): the step stays on top for a retry.
   */
  refusedUndo?: (error: unknown) => boolean;
}

export interface ScheduleHistory {
  /** A step whose write has been answered already. A write that is sent now goes through `write`, so that an undo pressed before its answer knows of it. */
  push: (entry: HistoryEntry) => void;
  /**
   * Runs a write, which hands its step to `push` when it has been answered. The page shows a change at once and the answer takes a second or so, and Ctrl+Z is pressed
   * in that second: an undo waits for the writes that are under way and takes back the one begun LAST, never an older step in its place. A write that failed has nothing
   * to take back (its error has been told), and then nothing is undone. A step stands where its write BEGAN, whatever order the answers come in. A question to the reader
   * (Direkt's, which a write is run again after) is best asked around `write` and not inside it: what waits for an answer from a person is no write.
   */
  write: <T>(run: (push: (entry: HistoryEntry) => void) => Promise<T>) => Promise<T>;
  /**
   * The session's steps as they stand: the ones done, oldest first, and the ones undone, in the order a redo takes them (E9). `lost` is how many
   * steps have left the history without being undone (the oldest, past the depth the history keeps, and one that could not be undone for good, see
   * `refusedUndo`): what they did stands, and the first of the done steps is then not where the session began.
   */
  steps: () => { done: readonly HistoryEntry[]; undone: readonly HistoryEntry[]; lost?: number };
  /** Null when there is nothing to take back, or an undo or a redo is under way already. Throws `WriteUnanswered` when the write it is to take back has had no answer in time. */
  undo: () => Promise<HistoryEntry | null>;
  /** As `undo`: null when there is nothing to do again, and `WriteUnanswered` when a write under way has had no answer in time. */
  redo: () => Promise<HistoryEntry | null>;
  canUndo: boolean;
  canRedo: boolean;
  /** What is under way, the wait for the writes before it included: the button says so, since the board shows nothing until it is done. */
  working: "undo" | "redo" | null;
  clear: () => void;
}

/** An undo or a redo that waited WAIT_MS for a write that has not been answered, and did nothing (`answeredInTime`). Nothing of it is the gateway's: the reader is told in the page's words. */
export class WriteUnanswered extends Error {
  constructor() {
    super("A write under way has not been answered: nothing was undone or redone");
    this.name = "WriteUnanswered";
  }
}

const MAX_DEPTH = 100;

/** How long an undo or a redo waits for the writes under way. The gateway answers within some twenty seconds; a link that has died without saying so never does. */
const WAIT_MS = 30_000;

/** A write that has been sent and not answered. `entry` is the step it handed over, or null until it has, and for good if it failed or changed nothing. */
interface Write {
  /** When it began, in the order things are begun in; and how many times the history had been cleared then: a write of a history that has been cleared is no write of the new one. */
  at: number;
  clears: number;
  entry: HistoryEntry | null;
  answered: Promise<void>;
}

/**
 * Whether the writes have been answered: false when they have not in WAIT_MS. A write that has not can still land, so no OLDER step is taken back in its place and nothing is done again,
 * but the next press is heard: a write that is never answered would otherwise shut the undo, the redo and the walk of the session's steps until the page is loaded again (g587).
 */
function answeredInTime(writes: readonly Write[]): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), WAIT_MS);
  });
  return Promise.race([Promise.all(writes.map((write) => write.answered)).then(() => true), late]).finally(() => clearTimeout(timer));
}

/** `told` is given the warnings a step's write drew, after the step is taken. A page whose steps write lessons gives it (schedule-history-answers.inventory.test.ts holds them to it). */
export function useScheduleHistory(told?: (warnings: readonly StaffingWarning[]) => void): ScheduleHistory {
  const say = useRef(told);
  say.current = told;
  const tell = (answer: StepAnswer) => {
    const warnings = (answer as { warnings?: readonly StaffingWarning[] } | null | undefined)?.warnings;
    if (warnings?.length) say.current?.(warnings);
  };
  const undoStack = useRef<HistoryEntry[]>([]);
  const redoStack = useRef<HistoryEntry[]>([]);
  const working = useRef<"undo" | "redo" | null>(null);
  const lost = useRef(0);
  // The writes under way, oldest first; and the order things were begun in, which is the order of the steps. `cut` holds when the newest step was begun, and how many
  // times the history has been cleared: a step undone is redone only while nothing has been done since the undo was PRESSED, and a write of the year that was left
  // does not stand in the next one's history.
  const writes = useRef<Write[]>([]);
  const begun = useRef({ count: 0 });
  const cut = useRef({ newest: 0, clears: 0 });
  const [, bump] = useState(0);
  const refresh = () => bump((n) => n + 1);
  /** The writes under way that are of this history: one begun before it was cleared leaves no step in it, and is nothing to wait for or to undo. */
  const underWay = () => writes.current.filter((write) => write.clears === cut.current.clears);

  /** Puts a step where what it is of began. */
  const insert = useCallback((entry: HistoryEntry, at: number) => {
    const stack = undoStack.current;
    entry.begunAt = at;
    let place = stack.length;
    while (place > 0 && (stack[place - 1]!.begunAt ?? 0) > at) place--;
    stack.splice(place, 0, entry);
    if (stack.length > MAX_DEPTH) {
      stack.shift();
      lost.current++;
    }
  }, []);

  const add = useCallback(
    (entry: HistoryEntry, at: number) => {
      entry.at ??= Date.now();
      insert(entry, at);
      redoStack.current = [];
      cut.current.newest = Math.max(cut.current.newest, at);
      refresh();
    },
    [insert],
  );

  const push = useCallback((entry: HistoryEntry) => add(entry, ++begun.current.count), [add]);

  const write = useCallback(
    <T,>(run: (push: (entry: HistoryEntry) => void) => Promise<T>): Promise<T> => {
      const at = ++begun.current.count;
      const { clears } = cut.current;
      const current: Write = { at, clears, entry: null, answered: Promise.resolve() };
      const result = run((entry) => {
        if (cut.current.clears !== clears) return;
        current.entry = entry;
        add(entry, at);
      });
      // The undo button is off when there is nothing to undo: a first write under way is something.
      const first = undoStack.current.length === 0 && underWay().length === 0;
      writes.current.push(current);
      if (first) refresh();
      const done = () => {
        writes.current = writes.current.filter((other) => other !== current);
        if (undoStack.current.length === 0 && underWay().length === 0) refresh();
      };
      current.answered = result.then(done, done);
      return result;
    },
    [add],
  );

  const undo = useCallback(async (): Promise<HistoryEntry | null> => {
    if (working.current) return null;
    const pending = underWay();
    const last = pending[pending.length - 1];
    const top = undoStack.current[undoStack.current.length - 1];
    if (!last && !top) return null;
    working.current = "undo";
    refresh();
    const pressed = ++begun.current.count;
    const { clears } = cut.current;
    // What was begun last before the press is what is taken back: the write under way that began last, unless a step that is done was begun after it (a newer write that has been
    // answered, a step handed in with `push`). Not the step of a write begun after the press, which an answer may put on top meanwhile: `top` is read now.
    const mine = last && (!top || last.at > (top.begunAt ?? 0)) ? last : null;
    let entry: HistoryEntry | null | undefined;
    try {
      // A write under way is waited for, with those begun before it, and it is its own step or none.
      // Not in time, and the write is the newest: it has handed over no step, and nothing is taken back. A step newer than a write that does not answer is taken back all the same.
      if (last) await answeredInTime(pending);
      if (cut.current.clears !== clears) return null;
      entry = mine ? mine.entry : top;
      // Without a step it is still under way, which nobody has told, or it has been answered: it failed (its own error has been told) or changed nothing.
      if (!entry) {
        if (mine && writes.current.includes(mine)) throw new WriteUnanswered();
        return null;
      }
      const answer = await entry.undo();
      tell(answer);
      // Found and not popped: a write answered while this one was being taken back has put its step on top.
      undoStack.current = undoStack.current.filter((other) => other !== entry);
      if (cut.current.newest < pressed && cut.current.clears === clears) redoStack.current.push(entry);
      return entry;
    } catch (error) {
      if (entry?.refusedUndo?.(error)) {
        undoStack.current = undoStack.current.filter((other) => other !== entry);
        // A step of a history that has been cleared since is no loss of the new one.
        if (cut.current.clears === clears) lost.current++;
      }
      throw error;
    } finally {
      working.current = null;
      refresh();
    }
  }, []);

  const redo = useCallback(async (): Promise<HistoryEntry | null> => {
    if (working.current || redoStack.current.length === 0) return null;
    working.current = "redo";
    refresh();
    const at = ++begun.current.count;
    const { clears } = cut.current;
    let entry: HistoryEntry | undefined;
    try {
      // A write under way makes the redo of what came before it one of nothing, once it has been answered (its step ends the redo stack).
      const pending = underWay();
      if (pending.length > 0 && !(await answeredInTime(pending))) {
        if (cut.current.clears !== clears) return null;
        throw new WriteUnanswered();
      }
      entry = redoStack.current[redoStack.current.length - 1];
      if (!entry) return null;
      tell(await entry.redo());
      redoStack.current.pop();
      if (cut.current.clears === clears) insert(entry, at);
      return entry;
    } catch (error) {
      // A redo the judge refuses for good is skipped as an undo is: left on top it would shut every older undone step behind it (g471 L-2). It was not redone, so it is in neither stack.
      if (entry?.refusedUndo?.(error) && cut.current.clears === clears) redoStack.current = redoStack.current.filter((other) => other !== entry);
      throw error;
    } finally {
      working.current = null;
      refresh();
    }
  }, [insert]);

  const steps = useCallback(() => ({ done: [...undoStack.current], undone: [...redoStack.current].reverse(), lost: lost.current }), []);

  const clear = useCallback(() => {
    undoStack.current = [];
    redoStack.current = [];
    lost.current = 0;
    cut.current.clears++;
    refresh();
  }, []);

  return {
    push,
    write,
    steps,
    undo,
    redo,
    canUndo: undoStack.current.length > 0 || underWay().length > 0,
    canRedo: redoStack.current.length > 0,
    working: working.current,
    clear,
  };
}

/**
 * Binds Ctrl/Cmd+Z (undo) and Ctrl/Cmd+Shift+Z or Ctrl+Y (redo). A failed
 * operation is routed to `onError` (the entry stays replayable on its stack)
 * and never escapes as an unhandled rejection — the toolbar buttons catch the
 * same failure and report it, so the shortcut must not be the one path that
 * fails silently.
 */
export function useHistoryKeyboard(
  history: Pick<ScheduleHistory, "undo" | "redo">,
  onDone?: (kind: "undo" | "redo", entry: HistoryEntry | null) => void,
  onError?: (kind: "undo" | "redo", error: unknown) => void,
): void {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      if (!mod) return;
      // A MODAL dialog that is open has the keyboard: the schedule behind it cannot be reached, and it may be a question that the write an undo would wait for is waiting on. The
      // dialogs the board is worked in beside (Byt plats and Ta in, modal={false}) are not modal: with one of them open, Ctrl+Z is the board's as ever.
      if (document.querySelector('[data-modal-overlay][data-state="open"], [aria-modal="true"]')) return;

      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        void history.undo().then(
          (entry) => onDone?.("undo", entry),
          (error) => onError?.("undo", error),
        );
      } else if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        void history.redo().then(
          (entry) => onDone?.("redo", entry),
          (error) => onError?.("redo", error),
        );
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [history, onDone, onError]);
}
