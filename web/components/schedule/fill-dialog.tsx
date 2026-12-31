"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FillChain } from "@/components/schedule/fill-chain";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Notice } from "@/components/ui/notice";
import { cn } from "@/lib/utils";
import { apiErrorText } from "@/lib/api-error-text";
import { engineMessage, type MessageLookup } from "@/lib/engine-message";
import { toastWarnings } from "@/lib/staffing-warnings";
import { ApiError } from "@/lib/api";
import { applyFill, brickRefOfKey, FILL_MOVABLE_REASONS, releaseFill, ASK_MAX_BRICKS, ASK_SECONDS, ASK_WARN_BRICKS, askEngine, askFailureOf, clockOf, cancelAsk, FILL_LEFT_REASONS, FILL_MAX_BRICKS, shownReasonOf, stoppingRulesOf, FILL_MAY_MOVE_DEFAULT, FILL_MAY_MOVE_MAX, fillFailureOf, fillFigures, handWorkOf, heldByLocks, proposalOfAnswer, proposeFill, RESTORE_CHANGED_SINCE, undoFill, type AskAnswer, type AskRequest, type FillApplied, type FillBlockedTime, type FillProposal, type FillReleased, type FillRequest, type FillScope, type FillUndone, type HandWork } from "@/lib/board-fill";
import { fetchTray, type BoardTray, type TrayBrick } from "@/lib/board-tray";
import { DIRECT_REACH_KEY, type DirectReach } from "@/lib/direct-reach";
import { bricksOfRound, holdsYear, planRounds, spanOfGroup, type FillRound } from "@/lib/fill-rounds";
import { uuidV4 } from "@/lib/crisis-view";
import { FILL_PASSES_MAX, runFillPasses, type FillPassPorts } from "@/lib/fill-passes";
import { fillPreview } from "@/lib/fill-store";
import { Link } from "@/i18n/navigation";
import { fillVersionName } from "@/lib/version-name";

/*
 * LÄGG DET SOM GÅR (E7a): the dialog that asks the gateway to lay the bricks of Att lägga, and takes the answer in.
 *
 * What is asked: a class, a year or the school. What comes back is a PROPOSAL: how many of the bricks fitted ("Lade 31 av 36. Ingenting annat flyttades."),
 * which did not and why, and the lessons themselves as dashed outlines on the board (components/schedule/fill-layer.tsx), which the dialog does not cover:
 * it is not modal, and sits in the corner. Nothing is written until "Ta in i schemat", which saves a version first and writes every lesson in one
 * transaction, locked; "Kasta" leaves the schedule as it was.
 *
 * Who answered is said, and what that is worth: the fill proves nothing. A brick it did not lay is "not laid by this", never "cannot be laid": that word
 * is the engine's when it has proved it. The dialog decides nothing, it says what the gateway answered.
 */

const TRAY_KEY = "boardTray";
/** A proposal that the gateway answered with nothing, said in a run of passes as `errors.proposeFailed` (a refusal or a failure of the question throws its own). */
class PassesProposeFailed extends Error {}
/** How long the toast of a Ta in, and with it its Ångra, stays up (as after the room optimisation and a swap). */
const UNDO_TOAST_MS = 15_000;
/** How long a restore has gone on before its status line is put up: one that answers at once would flash it past (g536 L-2). */
const STATUS_LINE_AFTER_MS = 500;
/**
 * One toast of a Ta in at a time. A school that fills a class at a time (the advice of a proposal that is too long) takes in again within the 15 seconds, and a toast
 * of its own for each left the first Ångra standing under the second: it restores the version before the FIRST fill, so it took the second fill with it, and the
 * words on it ("före påfyllningen") did not say which. The old toast is dismissed when the next is made (g523). It is not given the same id to be replaced by: sonner
 * keeps a toast's remaining time when it is replaced, so a second toast made after the first had been held by the pointer (or a tab in the background) lived only what
 * was left of the first's 15 seconds (g529).
 */
let lastTakenToast: string | number | undefined;

export interface FillDialogProps {
  /** The bricks marked in Att lägga (E5b): offered as a scope of their own, and the one the dialog opens on when there are any. */
  bricks?: readonly TrayBrick[];
  /** The scope the dialog opens on when no bricks are marked: the toast of a Gör plats asks for the whole school's left over (E20). A class otherwise. */
  openOn?: FillScope;
  open: boolean;
  onClose: () => void;
  /** Said while Ta in is writing, and when it is done: the toolbar does not draw the dialog anew meanwhile (g683 F12). */
  onTaking?: (taking: boolean) => void;
  yearId: string;
  /** When the page last read the grundschema's lessons: the tray is read again with it. */
  revision: number;
  groupById: ReadonlyMap<string, { name: string; gradeLevel?: number | null }>;
  subjectById: ReadonlyMap<string, { name: string }>;
  /** The page's names of rooms, for the rooms the chain under *I vägen* changes and the room the brick is laid in (E20). Left out, the chain says "byter sal" of a change and names no room. */
  roomName?: (roomId: string) => string | null | undefined;
  /**
   * The question before a change in Direkt that reaches families (P5, beslut 8; lib/use-direct-reach-ask.tsx `ask`): laying a lesson back from the
   * parking moves published lessons, and the gateway refuses it until the school has answered. Left out, Ta in is run as it is.
   */
  guard?: <T>(run: () => Promise<T>) => Promise<T>;
  /** Whether an error of `guard` is the reader's no to its question (Avbryt): not a failure, and nothing is said. */
  declined?: (error: unknown) => boolean;
  /**
   * Called when Ta in has written, and again when its Ångra has restored the schedule. The page lets go of the undo steps it holds (as after a swap or a room
   * optimisation): lessons laid back from the parking are lessons a step holds a snapshot of, and replaying the step would put one back where it stood
   * before the fill, with no word of it.
   */
  onApplied?: () => void;
  /**
   * Called, in place of `onApplied`, when the Ångra of a Ta in has restored the schedule. A restore makes anew the lessons it changes, under new ids, which a Ta in
   * does not (the lessons it lays keep theirs): the page's `afterRestore` lets go of its undo steps and of a selection whose lessons are gone, as after a restore in Versioner.
   */
  onRestored?: () => void;
  /**
   * The second question of a restore in Direkt, asked of the reader (lib/use-hand-work-ask.tsx; true when the numbers are accepted). It is asked by the head of the
   * dialog, which outlives it: the Ångra on the toast of a Ta in runs after the dialog is gone. Left out, a restore that asks it is not done, and the toast says that
   * Versioner is where it can be.
   */
  askHandWork?: (work: HandWork) => Promise<boolean>;
}

const REASONS = [...FILL_LEFT_REASONS, "TIME_TRIED", "OTHER"] as const;
/** The subjects named on the line of the bricks a school's rule leaves without a room, before "and N more". */
const LOCK_SUBJECTS_SHOWN = 4;
/** The classes with no lunch break that the dialog names: the rest are "och fler", and a school with that many has more to mend than a notice says. */
const NO_BREAK_SHOWN = 4;

/** A fill of more bricks than a proposal holds (E7c): its rounds, which one is next, and what each Ta in laid, so that the last can be taken back from the dialog. */
interface FillRun {
  /** The scope the run is of (`SCHOOL|`, `GRADE|9`): chosen another, the run waits until it is chosen again. */
  key: string;
  rounds: FillRound[];
  /** How many of the rounds are the plan's: those after them are passes over what was left over. */
  planned: number;
  /** Where the pass over what was left over began that is under way, or the plan (0). */
  passAt: number;
  at: number;
  /** Of a class over the cap: how many of its bricks, first in the tray's order, its earlier rounds asked and left. The next round goes on past them. */
  passed: number;
  /** `after` is what the Ta in left the year as: the Ångra restores only while it still is that (absent from an older gateway, and then no Ångra is offered here). */
  taken: Array<{ at: number; passed: number; versionId: string; laid: number; asked: number; moved: number; after?: string; /** The lessons the Ta in laid and moved: what Lås upp omgången hands to the engine. */ ids: string[]; /** Handed to the engine: no longer the school's, and no longer locked. */ released?: boolean; /** Set when the button (not the Ta in) handed the round over: how many rounds were taken then. A later round's Ångra puts back a version older than this hand-over, and with it the lock. */ releasedAt?: number; /** Of a round of a run of passes (E21): where its pass begins among the run's rounds, and how many rounds the pass had. The Ångra of the round puts the run back in that pass, and the line of the next round counts from there. */ passAt?: number; passOf?: number }>;
}

/** The run one round on, when the round at hand left `unlaid` of what it asked. */
function onward(run: Pick<FillRun, "rounds" | "at" | "passed">, unlaid: number): Pick<FillRun, "at" | "passed"> {
  // Two rounds of the same class follow each other, and only a class over the cap has two.
  const sameClass = run.rounds[run.at]?.groupIds[0] === run.rounds[run.at + 1]?.groupIds[0];
  return { at: run.at + 1, passed: sameClass ? run.passed + unlaid : 0 };
}

/**
 * Whole seconds since `active` last became true, ticking once a second, and 0 while it is not (g577 L-6: a Ta in that holds the year's lock for up to two
 * minutes said only "Tar in…" and gave no sign of progress). Here and not in a module of its own: the dialog is the only reader, and a new module re-slices the chunks.
 */
export function useSecondsSince(active: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) {
      setSeconds(0);
      return;
    }
    const began = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - began) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return seconds;
}

/** From how many seconds Ta in says how long it has gone on: a write that finishes in a few seconds needs no counter changing under the reader's eyes. */
const TAKING_SAYS_SECONDS_FROM = 5;

/**
 * What the fill can lay of the bricks a scope holds: the lessons it lays on their own, and a parallel block's cards when every brick of the block's cards is in the scope (the
 * gateway lays a block whole or not at all, board-fill/block-cards.ts).
 */
function layableAmong(bricks: readonly TrayBrick[], inScope: (brick: TrayBrick) => boolean): TrayBrick[] {
  const cut = new Set(bricks.filter((brick) => brick.card !== undefined && !inScope(brick)).map((brick) => brick.blockId));
  return bricks.filter((brick) => inScope(brick) && (brick.card !== undefined ? !cut.has(brick.blockId) : !brick.cannotPlace));
}

export function FillDialog({ open, onClose, yearId, revision, groupById, subjectById, guard, declined, onApplied, onRestored, askHandWork, onTaking, bricks = [], openOn = "CLASS", roomName }: FillDialogProps) {
  const t = useTranslations("fillDialog");
  const tDays = useTranslations("days");
  const tCommon = useTranslations("common");
  const tEngine = useTranslations("engineMessages");
  const queryClient = useQueryClient();
  const tTray = useTranslations("boardTray");
  // A read of its own, with each group's years: the tray panel's read carries none, and under the panel's key this one could be answered by it.
  const { data: tray, isLoading: trayLoading, isFetching: trayFetching, isError: trayFailed, refetch: readTrayAgain } = useQuery({ queryKey: [TRAY_KEY, yearId, revision, "grades"], queryFn: () => fetchTray(yearId, { withGrades: true }), staleTime: 30_000, enabled: open, placeholderData: (previous) => previous });

  const [chosenScope, setScope] = useState<FillScope>(bricks.length > 0 ? "BRICKS" : openOn);
  const [classId, setClassId] = useState("");
  const [grade, setGrade] = useState("");
  // The choice "får flytta" and its cap (E7a PR 2): off, and nothing that stands is moved. What the proposal was asked with is kept with it, since the words under it depend on that.
  const [mayMove, setMayMove] = useState(false);
  // The bricks of what was left that the reader has chosen to make room for (E13 d): by key, and let go whenever a proposal is shown or taken away.
  const [pickedLeft, setPickedLeft] = useState<ReadonlySet<string>>(new Set());
  // Lås upp omgången (E13): the lessons a Ta in lays are handed to the engine as they are laid, unlocked and the machine's, instead of locked and the school's. Off: as before.
  const [handOver, setHandOver] = useState(false);
  /** The round whose hand-over is on its way. */
  const [releasing, setReleasing] = useState<string | null>(null);
  const [cap, setCap] = useState(String(FILL_MAY_MOVE_DEFAULT));
  const [askedToMove, setAskedToMove] = useState<number | null>(null);
  const [phase, setPhase] = useState<"idle" | "asking" | "engine" | "taking">("idle");
  /** The write itself is on its way (and not the question before it, which the reader answers in their own time): the seconds Ta in says are counted from here. */
  const [writing, setWriting] = useState(false);
  const takingSeconds = useSecondsSince(writing);
  /** The engine's last answer to a question (Fråga motorn, E7b): what it laid is in `proposal` too, so that Ta in takes it in as it takes in the fill's; what it proved or could not decide is said here. */
  const [answer, setAnswer] = useState<AskAnswer | null>(null);
  /** What the answer is the answer to (the scope as it was asked): an answer is read only beside the selection it was given for, and not beside another the reader has chosen since. */
  const [answeredFor, setAnsweredFor] = useState<string | null>(null);
  /** The selection the fill's proposal on the screen was made for: its bricks are held only in a question about that selection, and the question about what it left over is offered only beside it. */
  const [proposedFor, setProposedFor] = useState<string | null>(null);
  const [proposal, setProposal] = useState<FillProposal | null>(null);
  /** What the version saved before Ta in is called: what the proposal was asked for, as it was asked ("Före påfyllning: 7A"). */
  const [versionName, setVersionName] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; stale: boolean } | null>(null);
  const asking = useRef<AbortController | null>(null);
  /** The id of the question at the engine while one is: what Avbryt names to the gateway, since the closed connection may not reach it. */
  const engineAsk = useRef<string | null>(null);
  /** Lets go of what is on its way: the request here and, for a question at the engine, the school's question on the gateway. */
  const letGo = () => {
    asking.current?.abort();
    const id = engineAsk.current;
    engineAsk.current = null;
    if (id !== null) void cancelAsk(id);
  };
  /** The versions whose Ångra has been pressed. Sonner keeps a toast and its button for 200 ms after a press, so a double click pressed it twice: two restores of one version, and a safety version for each. */
  const spent = useRef(new Set<string>());
  const [run, setRun] = useState<FillRun | null>(null);
  /** The dialog's own Ångra of a round is on its way. */
  const [restoring, setRestoring] = useState(false);
  /** The round's Ångra the reader has pressed and is asked about, and the one the gateway said cannot be taken back (the schedule has been written since). */
  const [asked, setAsked] = useState<string | null>(null);
  const [changed, setChanged] = useState<string | null>(null);
  const confirmUndo = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (asked !== null) confirmUndo.current?.focus();
  }, [asked]);
  /** Whether the dialog is still drawn: the Ångra on a toast runs after it is gone, and then there is no proposal of its own to let go of. */
  const mounted = useRef(true);
  /** The line that says which round is next: the focus goes there when a round is taken in or skipped, since the button the reader pressed is gone or off (a fieldset that is disabled while the write runs drops its focus). */
  const roundLine = useRef<HTMLParagraphElement | null>(null);
  const [roundMoved, setRoundMoved] = useState(0);
  /** Pass on pass in one press (E21): where the run has come, while it goes; what it did, when it has ended; and whether the reader has said stop (read between its steps). */
  const [passing, setPassing] = useState<{ pass: number; round: number; rounds: number; stage: "PLAN" | "ASK" | "TAKE"; laid: number } | null>(null);
  const [passesDone, setPassesDone] = useState<{ passes: number; tookIn: number; refused: number; changed: number; laid: number; moved: number; stopped: "NOTHING" | "EMPTY" | "CAP" | "CANCELLED" | "FAILED"; /** The first round the check refused or the board had changed under: where it was, and the sentence for why, as a refused Ta in says it. */ firstRefusal?: { pass: number; round: number; reason: string } } | null>(null);
  const cancelPasses = useRef(false);
  /** Avbryt of a run and the line that says how it ended: drawn outside the fieldset, which is disabled while a run goes (a button in a disabled fieldset can be neither pressed nor reached by Tab), and given the focus when the run begins and when it ends. */
  const stopButton = useRef<HTMLButtonElement | null>(null);
  const cancelAskButton = useRef<HTMLButtonElement | null>(null);
  const askButton = useRef<HTMLButtonElement | null>(null);
  const refocusAsk = useRef(false);
  const passesLine = useRef<HTMLParagraphElement | null>(null);

  // The years each group's pupils are in, as the gateway counts them for a year: sent with the tray, a teaching group's from its members' classes (the group itself has no year).
  const spans = useMemo(() => new Map((tray?.groups ?? []).map((group) => [group.studentGroupId, spanOfGroup(group.gradeSpan, groupById.get(group.studentGroupId)?.gradeLevel)])), [tray, groupById]);
  // The classes that have a brick left, and the years they are in, with their counts: what the gateway counts for each, read from the tray. A lesson a class waits for (samläsning) is a brick
  // under another class and nothing to lay here, so it is taken from the class's count: a year then counts it once.
  const classes = useMemo(
    () =>
      (tray?.groups ?? [])
        .map((group) => ({
          id: group.studentGroupId,
          name: groupById.get(group.studentGroupId)?.name ?? "",
          left: group.left - (tray?.waiting ?? []).filter((entry) => entry.studentGroupId === group.studentGroupId).length,
        }))
        .filter((entry) => entry.left > 0)
        .sort((a, b) => a.name.localeCompare(b.name, "sv")),
    [tray, groupById],
  );
  const grades = useMemo(() => {
    const byGrade = new Map<number, number>();
    for (const entry of classes) {
      const span = spans.get(entry.id);
      if (span) for (let year = span.min; year <= span.max; year += 1) byGrade.set(year, (byGrade.get(year) ?? 0) + entry.left);
    }
    return [...byGrade].sort((a, b) => a[0] - b[0]);
  }, [classes, spans]);
  const chosenClass = classes.some((entry) => entry.id === classId) ? classId : (classes[0]?.id ?? "");
  const chosenGrade = grades.some(([value]) => String(value) === grade) ? grade : String(grades[0]?.[0] ?? "");
  const left = tray?.tally.left ?? 0;
  /**
   * How many bricks the chosen scope asks about, the fill and Fråga motorn alike, as the GATEWAY counts them against its limits: the bricks it can lay (BoardFillService.propose and AskEngineService count `cannotPlace === null`). The
   * tray's own "kvar" (the labels above) also holds a parallel block's bricks and a post's with no teacher, which a proposal never lays, so a year that has 99 left and 84 to lay is
   * under the limit and must not be told it is over (the dialog would send the schemaläggare class by class for nothing).
   */
  const layable = useMemo(() => layableAmong(tray?.bricks ?? [], () => true), [tray]);
  // The marked bricks are the tray's of now (it lets a mark go with its brick). With none left, the scope of the marked bricks is gone, and the class's stands.
  const scope: FillScope = chosenScope === "BRICKS" && bricks.length === 0 ? "CLASS" : chosenScope;
  const inGrade = (brick: TrayBrick) => holdsYear(spans.get(brick.studentGroupId), Number(chosenGrade));
  // planRounds takes one year a group: the chosen year in a year's fill, and in the whole school's the highest of the years its pupils are in.
  const roundGroups = new Map([...spans].map(([id, span]) => [id, { name: groupById.get(id)?.name ?? "", gradeLevel: scope === "GRADE" ? Number(chosenGrade) : (span?.max ?? null) }]));
  // A year or the school with more bricks than a proposal holds goes in rounds (lib/fill-rounds.ts), and stays in them while its run does.
  const scopeBricks = scope === "SCHOOL" ? layable : scope === "GRADE" ? layableAmong(tray?.bricks ?? [], inGrade) : [];
  const runKey = `${scope}|${scope === "GRADE" ? chosenGrade : ""}`;
  const running = run !== null && run.key === runKey ? run : null;
  const inRounds = running !== null || scopeBricks.length > FILL_MAX_BRICKS;
  const rounds = running?.rounds ?? (inRounds ? planRounds(scopeBricks, roundGroups, FILL_MAX_BRICKS) : []);
  const planned = running?.planned ?? rounds.length;
  const at = running?.at ?? 0;
  /** The round that is next; null when they are all done: what is left over is then planned in rounds of its own, so that every brick of it is asked. */
  const round = inRounds ? (rounds[at] ?? null) : null;
  const passed = running?.passed ?? 0;
  const roundBricks = round !== null ? bricksOfRound(round, scopeBricks, FILL_MAX_BRICKS, passed) : [];
  /** When the rounds are done and something is left: it can be asked again, with whatever is chosen now. */
  const leftOverNext = running !== null && round === null && scopeBricks.length > 0;
  /** The bricks the scope holds that the fill lays, or null for the marked ones (which are counted as they stand). */
  const scopeList: readonly TrayBrick[] | null =
    scope === "BRICKS" ? null : scope === "CLASS" ? layableAmong(tray?.bricks ?? [], (brick) => brick.studentGroupId === chosenClass) : inRounds ? roundBricks : scopeBricks;
  const scopeLeft = scopeList === null ? bricks.length : scopeList.length;
  /** What the engine is asked about: a block's card is no brick of its question (the gateway's ask counts the bricks no block holds), so the cards are not counted against its 80 (E7c). */
  const askLeft = scopeList === null ? bricks.length : scopeList.filter((brick) => brick.card === undefined).length;
  /** The bricks of the scope that no fill lays, said beside it: a post with no teacher, listed by post with the way to it, and a parallel block's. */
  const ofScope = (brick: TrayBrick): boolean => scope === "SCHOOL" || (scope === "GRADE" && inGrade(brick)) || (scope === "CLASS" && brick.studentGroupId === chosenClass);
  const reached = new Set(scope === "BRICKS" ? [] : layableAmong(tray?.bricks ?? [], ofScope));
  const outOfReach = (tray?.bricks ?? []).filter((brick) => brick.cannotPlace && ofScope(brick) && !reached.has(brick));
  /** Whether the scope holds a block's cards, laid whole or not at all. */
  const hasCards = [...reached].some((brick) => brick.card !== undefined);
  const noTeacher = [...outOfReach.filter((brick) => brick.cannotPlace === "NO_TEACHER").reduce((posts, brick) => posts.set(brick.postId, { ...brick, count: (posts.get(brick.postId)?.count ?? 0) + 1 }), new Map<string, TrayBrick & { count: number }>()).values()];
  const inBlocks = outOfReach.filter((brick) => brick.cannotPlace === "BLOCK").length;
  /** The board's layer did not arrive, so the proposal is not drawn: the dialog does not say that it is (g529 L-7). */
  const drawFailed = useSyncExternalStore(fillPreview.subscribe, fillPreview.drawFailed, () => false);

  // Whatever is drawn on the board goes when the dialog does, and a request still on its way is let go.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      fillPreview.set(null);
      letGo();
    };
  }, []);
  useEffect(() => {
    if (roundMoved > 0) roundLine.current?.focus();
  }, [roundMoved]);
  useEffect(() => {
    if (phase === "idle" && refocusAsk.current) {
      refocusAsk.current = false;
      askButton.current?.focus();
    }
  }, [phase]);
  // A proposal came and the button that asked it (Föreslå) is disabled while it is asked, which takes the focus off it: the focus goes to the sentence that says what the proposal laid, so that
  // a reader who pressed the key is told, and is not left at the top of the page (A11y-1). Only when the focus was lost; a reader who has moved it keeps it.
  const resultLine = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    if (proposal === null) return;
    const active = document.activeElement;
    if (active === null || active === document.body) resultLine.current?.focus();
  }, [proposal]);
  // Lås upp omgången: the button is disabled while it hands over, which takes the focus off it, and gone when it has. The focus goes to the round's own line, which says it was handed to the
  // engine, or back to the button when the hand-over was refused (A11y-2), which after Lås upp omgångarna is that button and not the last round's own (A11y-3). Only when the focus was lost.
  const roundLines = useRef(new Map<string, HTMLLIElement>());
  const unlockButtons = useRef(new Map<string, HTMLButtonElement>());
  const roundsButton = useRef<HTMLButtonElement>(null);
  const [handedOverFor, setHandedOverFor] = useState<{ round: string; ofAll: boolean } | null>(null);
  useEffect(() => {
    if (handedOverFor === null || releasing !== null) return;
    const active = document.activeElement;
    const { round: of, ofAll } = handedOverFor;
    // The button for all the rounds is gone when they are all handed over: then the last round's line says so.
    if (active === null || active === document.body) ((ofAll ? roundsButton.current : null) ?? unlockButtons.current.get(of) ?? roundLines.current.get(of))?.focus();
    setHandedOverFor(null);
  }, [handedOverFor, releasing]);
  const askingEngineNow = phase === "engine";
  useEffect(() => {
    if (askingEngineNow) cancelAskButton.current?.focus();
  }, [askingEngineNow]);
  const passesGoing = passing !== null;
  useEffect(() => {
    if (passesGoing) stopButton.current?.focus();
  }, [passesGoing]);
  useEffect(() => {
    if (passesDone !== null) passesLine.current?.focus();
  }, [passesDone]);

  const labelOf = (subjectId: string, groupId: string) => `${subjectById.get(subjectId)?.name ?? ""} ${groupById.get(groupId)?.name ?? ""}`.trim();

  /**
   * What the version is called, or null when the page cannot say what was asked (a class it has no name for: it was removed meanwhile, or its name has nothing
   * a reader can see, blanks and the zero-width and other format characters that `trim()` leaves): the gateway's own name then stands. A name of those made
   * "Före påfyllning: " with the colon last, which is what the missing class was meant not to give (g523 L-4, g518 L-7). Swedish, whatever language the writer reads:
   * it is data that a colleague on the other language reads too, and Versioner words it for each reader (lib/version-name.ts, g529 L-10).
   */
  const versionNameOf = (body: FillRequest, next = round, among = rounds): string | null => {
    // A round is named by its year, and by which of the year's rounds it is when the year has more than one; the school's own name when its classes have none.
    if (inRounds) {
      if (next === null || next.grade === null) return fillVersionName(scope === "GRADE" ? { kind: "GRADE", grade: Number(chosenGrade) } : { kind: "SCHOOL" });
      const ofYear = among.filter((entry) => entry.grade === next.grade);
      return fillVersionName({ kind: "GRADE", grade: next.grade, ...(ofYear.length > 1 ? { round: ofYear.indexOf(next) + 1 } : {}) });
    }
    if (body.scope === "CLASS") return fillVersionName({ kind: "CLASS", name: groupById.get(body.studentGroupId ?? "")?.name ?? "" });
    if (body.scope === "GRADE") return fillVersionName({ kind: "GRADE", grade: body.gradeLevel ?? 0 });
    // The marked bricks have no name of their own: the gateway's ("Före påfyllning") stands.
    return body.scope === "BRICKS" ? null : fillVersionName({ kind: "SCHOOL" });
  };

  /** The selection a question is about: the scope and what names it. The answer is shown only while the reader still has that selection. */
  const selectionOf = (body: FillRequest): string => `${body.scope}|${body.studentGroupId ?? ""}|${body.gradeLevel ?? ""}|${body.bricks?.map((brick) => `${brick.postId}.${brick.teacherId}.${brick.minutes}.${brick.nth}`).join() ?? ""}`;

  /** The cap as a number the gateway takes: a whole number from one to its most, and the default for what is not one. */
  const capNumber = Math.min(FILL_MAY_MOVE_MAX, Math.max(1, Math.floor(Number(cap)) || FILL_MAY_MOVE_DEFAULT));
  const request = (next = round): FillRequest | null => {
    const moving = mayMove ? { mayMove: { max: capNumber } } : {};
    const named = (list: readonly TrayBrick[]) => list.map(({ postId, teacherId, minutes, nth }) => ({ postId, teacherId, minutes, nth }));
    // A round names its bricks: the gateway takes the list as it takes the marked ones.
    if (inRounds) {
      // A round other than the one at hand is the first of a new pass, which has passed nothing.
      const list = next === null ? [] : bricksOfRound(next, scopeBricks, FILL_MAX_BRICKS, next === round ? passed : 0);
      return list.length === 0 ? null : { academicYearId: yearId, scope: "BRICKS", bricks: named(list), ...moving };
    }
    // More marked than a proposal holds is not asked at all (the gateway refuses the list), and the dialog says why.
    if (scope === "BRICKS") return bricks.length > FILL_MAX_BRICKS ? null : { academicYearId: yearId, scope, bricks: named(bricks), ...moving };
    if (scope === "CLASS") return chosenClass === "" ? null : { academicYearId: yearId, scope, studentGroupId: chosenClass, ...moving };
    if (scope === "GRADE") return chosenGrade === "" ? null : { academicYearId: yearId, scope, gradeLevel: Number(chosenGrade), ...moving };
    return { academicYearId: yearId, scope, ...moving };
  };

  const show = (next: FillProposal | null) => {
    setProposal(next);
    setPickedLeft(new Set());
    fillPreview.set(
      next
        ? {
            proposal: next,
            labels: new Map([
              ...[...next.placed, ...next.left].map((entry): [string, string] => [entry.key, labelOf(entry.subjectId, entry.studentGroupId)]),
              // A lesson that is moved is drawn where it goes, under the name it stands by.
              ...(next.moved ?? []).map((entry): [string, string] => [`moved:${entry.lessonId}`, labelOf(entry.subjectId, entry.studentGroupId)]),
            ]),
          }
        : null,
    );
  };

  const propose = async (next = round, among = rounds, only?: FillRequest) => {
    // `only` is a question about some of the selection's bricks (Gör plats för de valda): it is the selection's own as far as the run is concerned, so what it is the answer to is the
    // selection and not its list, and a Ta in of it goes on as the round's (the bricks it does not name stay on the tray, as what a proposal leaves does).
    const selection = request(next);
    const body = only ?? selection;
    if (body === null || phase !== "idle") return;
    // The box shows the number that is asked, not what was typed in it ("0" is asked as five, "99" as thirty): the page does not ask for one number and show another (g546 L-6).
    if (mayMove) setCap(String(capNumber));
    letGo();
    setPassesDone(null);
    const controller = new AbortController();
    asking.current = controller;
    if (inRounds && running === null) setRun({ key: runKey, rounds, planned: rounds.length, passAt: 0, at: 0, passed: 0, taken: [] });
    setPhase("asking");
    setError(null);
    setAnswer(null);
    show(null);
    try {
      const answer = await proposeFill(body, controller.signal);
      if (controller.signal.aborted) return;
      if (answer === null) setError({ text: t("errors.proposeFailed"), stale: false });
      else {
        show(answer);
        setProposedFor(selectionOf(only !== undefined && selection !== null ? selection : body));
        setVersionName(versionNameOf(selection ?? body, next, among));
        setAskedToMove(body.mayMove?.max ?? null);
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError({ text: apiErrorText(failure, tCommon), stale: false });
        // A round names its bricks, so a colleague's change to them is refused as stale: the tray is read again, or the same list is asked again until something else reads it.
        if (fillFailureOf(failure).kind === "STALE") readBoardAgain();
      }
    } finally {
      if (!controller.signal.aborted) setPhase("idle");
    }
  };

  /**
   * FRÅGA MOTORN (E7b): the bricks of the scope asked of the engine as one question, with every other lesson held where it stands. `leftOver` asks only about what the fill proposal left:
   * what it laid is held where it lies (`hold`), and the proposal is kept when the engine does not lay everything, so that it can still be taken in. A laid answer replaces the proposal with the
   * one that has both, and Ta in takes it in as it takes in the fill's. The engine's time is its own twenty seconds: nothing here is a timeout of the page's, and a question that has not answered
   * by then is the engine's "hann inte avgöra", which is never said as "går inte".
   */
  const askTheEngine = async (leftOver: boolean) => {
    const base = request();
    if (base === null || phase !== "idle") return;
    // What the fill laid is held only when it moved nothing that stands (what it moved is not where the schedule has it), and when the page has no such proposal the fill is asked first.
    let held = leftOver && proposal !== null && proposal.answeredBy === "FILL" && proposedFor === selectionOf(base) && (proposal.moved?.length ?? 0) === 0 ? proposal : null;
    const body: AskRequest = {
      academicYearId: base.academicYearId,
      scope: base.scope,
      ...(base.studentGroupId !== undefined ? { studentGroupId: base.studentGroupId } : {}),
      ...(base.gradeLevel !== undefined ? { gradeLevel: base.gradeLevel } : {}),
      ...(base.bricks !== undefined ? { bricks: base.bricks } : {}),
      ...(held !== null && held.placed.length > 0 ? { hold: held.placed.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clockOf(entry.startMinutes), roomId: entry.roomId })), basis: held.basis } : {}),
    };
    letGo();
    const controller = new AbortController();
    asking.current = controller;
    setPhase("engine");
    setError(null);
    setAnswer(null);
    if (held === null) show(null);
    try {
      if (leftOver && held === null) {
        const { mayMove: _mayMove, ...withoutMoving } = base;
        const fresh = await proposeFill(withoutMoving, controller.signal);
        if (controller.signal.aborted) return;
        if (fresh === null) {
          setError({ text: t("errors.proposeFailed"), stale: false });
          return;
        }
        show(fresh);
        setProposedFor(selectionOf(base));
        held = fresh;
        if (fresh.placed.length > 0) {
          body.hold = fresh.placed.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clockOf(entry.startMinutes), roomId: entry.roomId }));
          body.basis = fresh.basis;
        }
      }
      const askId = uuidV4();
      engineAsk.current = askId;
      const given = await askEngine({ ...body, askId }, controller.signal).finally(() => {
        // Answered or refused: the gateway holds nothing of this question any more.
        if (engineAsk.current === askId) engineAsk.current = null;
      });
      if (controller.signal.aborted) return;
      if (given === null) {
        setError({ text: t("errors.askFailed"), stale: false });
        return;
      }
      setAnswer(given);
      setAnsweredFor(selectionOf(base));
      setVersionName(versionNameOf(base));
      setAskedToMove(null);
      // What the engine laid is a proposal like the fill's, together with what the question held; what it proved or could not decide leaves the fill's proposal as it was.
      if (given.outcome === "LAID") {
        show(proposalOfAnswer(given, held));
        // What it laid is for this selection, which a Ta in books as a round only while it is the selection of the round at hand (g689 F6).
        setProposedFor(selectionOf(base));
      }
    } catch (failure) {
      if (controller.signal.aborted) return;
      const found = askFailureOf(failure);
      const text =
        found.kind === "STALE"
          ? t("errors.stale")
          : found.kind === "BUSY"
            ? t(found.reason === "GENERATE" ? "errors.askBusyGenerate" : "errors.askBusyOther")
            : found.kind === "TOO_MANY"
              ? t("askTooMany", { count: found.asked, max: found.max })
              : found.kind === "CANNOT_HOLD"
                ? t("errors.askCannotHold", { reason: found.reason, lessons: found.lessons, className: found.className, day: found.dayOfWeek > 0 ? tDays(String(found.dayOfWeek)) : "", named: found.named, refusal: found.refusal })
                : found.kind === "WEEK_REFUSED"
                  ? t("errors.askWeekRefused", { lunch: found.lunch ? 1 : 0, className: found.className, day: found.dayOfWeek > 0 ? tDays(String(found.dayOfWeek)) : "" })
                  : found.kind === "ENGINE_FAULT"
                    ? t("errors.askEngineFault")
                    : apiErrorText(failure, tCommon);
      setError({ text, stale: found.kind === "STALE" });
    } finally {
      if (!controller.signal.aborted) setPhase("idle");
    }
  };

  /** Lets a question to the engine go: its answer, if it comes, is no one's, and the button is the reader's again (g572 L-6). */
  const cancelAsking = () => {
    letGo();
    asking.current = null;
    // Avbryt, which had the focus, goes with the question: the button that asked is where the focus goes (g769b L1), when the button is the reader's again.
    refocusAsk.current = true;
    setPhase("idle");
    setError(null);
  };

  /** What is left over after the plan, in rounds of its own, and the first of them asked at once. */
  /**
   * "Gör plats för de valda" (E13 d): what was left, chosen brick by brick, asked again with "får flytta" on, together with what the proposal laid. The question is those bricks and
   * nothing else, so the bricks that were left and not chosen are not in it, and what was laid is laid again as the planner lays it: a proposal is a whole answer, and a Ta in of it
   * is the one that writes. Only the bricks "får flytta" can make room for are offered (NO_FREE_START, NO_ROOM, JUDGE).
   */
  const makeRoomForPicked = () => {
    if (!proposal || phase !== "idle" || pickedLeft.size === 0) return;
    const refs = [...proposal.placed.map((entry) => entry.key), ...pickedLeft].flatMap((key) => brickRefOfKey(key) ?? []);
    if (refs.length > FILL_MAX_BRICKS) return;
    setMayMove(true);
    setCap(String(capNumber));
    void propose(round, rounds, { academicYearId: yearId, scope: "BRICKS", bricks: refs, mayMove: { max: capNumber } });
  };

  const proposeLeftOver = () => {
    if (running === null) return;
    const more = planRounds(scopeBricks, roundGroups, FILL_MAX_BRICKS);
    const among = [...running.rounds, ...more];
    setRun({ ...running, rounds: among, passAt: running.rounds.length, passed: 0 });
    void propose(more[0]!, among);
  };

  /** A round the reader does not want (or that has nothing to lay): on to the next, with nothing written. */
  const skipRound = () => {
    discard();
    setRun({ key: runKey, rounds, planned, passAt: running?.passAt ?? 0, ...onward({ rounds, at, passed }, roundBricks.length), taken: running?.taken ?? [] });
    setRoundMoved((count) => count + 1);
  };

  const discard = () => {
    letGo();
    show(null);
    setAnswer(null);
    setError(null);
    setPhase("idle");
  };

  /** What a refused or unanswered write leaves stale: the tray and the lessons the board draws. */
  const readBoardAgain = () => {
    for (const key of [TRAY_KEY, "masterLessons", "calendarLessons", "teacherLessons", "scheduleVersions"]) void queryClient.invalidateQueries({ queryKey: [key] });
  };

  /**
   * The Ångra on the toast of a Ta in: the version saved before it, restored. It is the whole grundschema as that version had it, so a colleague's change after
   * the Ta in goes too: the toast says so, is up for a few seconds only, and the restore saves a version of its own first. It runs from a toast, after the
   * dialog may be gone, so it uses only what it was given.
   *
   * In Direkt the restore carries the published rows with it (restore-calendar.ts, E9's återställning i Direkt), and so it asks what a change there asks, as the Ta in
   * did: the school's question first (`guard`, the page's, asked once), and, when the restore would take published lessons somebody has worked on, the numbers
   * (409 RESTORE_LOSES_HAND_WORK), which the reader accepts by the restore going again with the count (`askHandWork`, the head's). A no to either leaves the schedule as
   * it is and says so. A gateway without #522 leaves every published lesson of the year without its master and the next publication writes the week twice.
   *
   * `laid` is the number of lessons the Ta in put in: what the Ångra took back of them, which the toast says (the version's own size is the whole year's lessons); `movedBack` is
   * the number of lessons it moved ("får flytta"), which the restore puts where they stood.
   */
  const undo = async (versionId: string, laid: number, movedBack: number, after?: string): Promise<"DONE" | "CHANGED" | "NO"> => {
    if (spent.current.has(versionId)) return "NO";
    spent.current.add(versionId);
    // The status line is up while the restore runs, when it takes long enough to need one: in a school with many published lessons it takes seconds, up to half a minute, and
    // the toast the reader pressed is gone (Versioner has its status line under its question). It is put up when the restore has gone on for STATUS_LINE_AFTER_MS, since one
    // that answers at once (nothing published, or Utkast) would flash it past, and it says "many published lessons" only for a school the page knows publishes in Direkt with a
    // publication that holds: the question of Direkt, which the page has read, says so. It is made inside what `guard` runs, so it is not up while a question is asked, and it
    // is taken away whatever the answer, before the answer is said (g529 L-9, g536 L-2).
    const restore = (confirmHandChanged?: number): Promise<FillUndone> => {
      const run = async (): Promise<FillUndone> => {
        let working: string | number | undefined;
        const timer = setTimeout(() => {
          const reach = queryClient.getQueryData<DirectReach>(DIRECT_REACH_KEY);
          // The question of Direkt is read for the year the school has a publication in; the dialog may stand on another year, and then it has nothing to say of this one (g536 L-7).
          working = toast.loading(t(reach?.mode === "DIRECT" && reach.period !== null && reach.academicYearId === yearId ? "undoingPublished" : "undoing"));
        }, STATUS_LINE_AFTER_MS);
        try {
          return await undoFill(versionId, confirmHandChanged, after);
        } finally {
          clearTimeout(timer);
          if (working !== undefined) toast.dismiss(working);
        }
      };
      return guard ? guard(run) : run();
    };
    try {
      let confirmed: number | undefined;
      let result: FillUndone;
      for (;;) {
        try {
          result = await restore(confirmed);
          break;
        } catch (failure) {
          const work = handWorkOf(failure);
          if (work === null || !askHandWork) throw failure;
          // The numbers are asked again if they have moved since the reader accepted them: the count sent back is the gateway's own, never one the reader did not see.
          if (!(await askHandWork(work))) {
            toast.message(t("undoNotDone"));
            spent.current.delete(versionId);
            return "NO";
          }
          confirmed = work.handChanged;
        }
      }
      for (const key of [TRAY_KEY, "masterLessons", "calendarLessons", "teacherLessons", "scheduleVersions"]) void queryClient.invalidateQueries({ queryKey: [key] });
      (onRestored ?? onApplied)?.();
      // In Direkt the restore can take published lessons off the calendar, which families see, and tells the people it reaches (SCHEDULE_CHANGED, once each): both said,
      // as the restore in Versioner says them (g530 L-5).
      // A restore that laid back a parked lesson with published rows moves them (moved) rather than takes them (removed), and tells the people it reaches in both cases:
      // the number told stands after what was done to the calendar, as Versioner says it, and never alone.
      const moved = result.calendar?.moved ?? 0;
      const taken = result.calendar?.removed ?? 0;
      const told = result.calendar?.told ?? 0;
      const description = [moved > 0 ? t("undoneMoved", { count: moved }) : "", taken > 0 ? t("undoneCalendar", { count: taken }) : "", told > 0 ? t("undoneTold", { count: told }) : ""].filter(Boolean).join(" ");
      toast.success(movedBack > 0 ? t("undoneWithMoves", { count: laid, moved: movedBack }) : t("undone", { count: laid }), description === "" ? undefined : { description });
      return "DONE";
    } catch (failure) {
      // Nothing was restored, so it can be asked again (a round's Ångra stays in the dialog).
      spent.current.delete(versionId);
      // The school said no to its question (Avbryt): the toast is gone and nothing was restored, which is said once.
      if (declined?.(failure)) toast.message(t("undoNotDone"));
      // The year's regeneration lock: a Generera, an apply of a schemaförslag or another restore is rewriting the year right now.
      else if (failure instanceof ApiError && failure.code === "SCHEDULE_BUSY") toast.error(t("undoBusy"));
      // A restore that asks what only Versioner can, with no one to ask (the page gave no `askHandWork`): nothing was restored.
      else if (failure instanceof ApiError && failure.status === 409 && (failure.code === "RESTORE_LOSES_HAND_WORK" || failure.code === "DIRECT_REACH_UNANSWERED")) toast.error(t("undoAsksInVersions"));
      else toast.error(apiErrorText(failure, tCommon));
      return failure instanceof ApiError && failure.code === RESTORE_CHANGED_SINCE ? "CHANGED" : "NO";
    }
  };

  /** The Ångra of a round: the restore of the version before it, and the run steps back to the round. Only the last round's is offered: an earlier one's would take the later ones with it. */
  const takeBack = async (entry: FillRun["taken"][number]) => {
    setAsked(null);
    setRestoring(true);
    try {
      const outcome = await undo(entry.versionId, entry.laid, entry.moved, entry.after);
      if (outcome === "CHANGED") setChanged(entry.versionId);
      if (outcome === "DONE") {
        setRun((current) => (current?.taken.at(-1)?.versionId === entry.versionId ? { ...current, at: entry.at, passed: entry.passed, ...(entry.passAt !== undefined ? { passAt: entry.passAt, rounds: current.rounds.slice(0, entry.passAt + (entry.passOf ?? 0)) } : {}), taken: current.taken.slice(0, -1).map((one, _, rest) => (one.releasedAt !== undefined && one.releasedAt > rest.length ? { ...one, released: false, releasedAt: undefined } : one)) } : current));
        // What the dialog proposed was made on the schedule before the restore: Ta in would be refused, and its outlines are drawn on a board that is gone.
        if (mounted.current) discard();
      }
    } finally {
      setRestoring(false);
    }
  };

  /**
   * "Lås upp omgången" (E13): the lessons a round laid and moved, handed to the engine: unlocked and the machine's, so that Generera can start from them ("Årets grundschema som det är")
   * and not hold them fast. It changes the year, so the last round's Ångra is held to the year as this leaves it (and puts back the lock with the lessons: the version before the round has
   * them locked).
   */
  /** Why a hand-over was refused: a lesson of the round is gone (a hand edit or a Generera has taken it) is said of the round, not as the Ta in's "proposal" is. */
  const handOverReason = (failure: unknown): string => (failure instanceof ApiError && failure.code === "BOARD_FILL_STALE" ? t("handOverStale") : apiErrorText(failure, tCommon));
  const handOverRound = async (entry: FillRun["taken"][number], ofAll = false): Promise<boolean> => {
    setReleasing(entry.versionId);
    try {
      const handed = await releaseFill(yearId, entry.ids);
      setRun((current) =>
        current === null
          ? current
          : {
              ...current,
              taken: current.taken.map((one, index) => ({ ...one, ...(one.versionId === entry.versionId ? { released: true, releasedAt: current.taken.length } : {}), ...(index === current.taken.length - 1 ? { after: handed.after } : {}) })),
            },
      );
      for (const key of [TRAY_KEY, "masterLessons", "calendarLessons", "teacherLessons", "scheduleVersions"]) void queryClient.invalidateQueries({ queryKey: [key] });
      onApplied?.();
      toast.success(t("handedOver", { released: handed.released, already: handed.already, kept: handed.kept.length }));
      return true;
    } catch (failure) {
      toast.error(handOverReason(failure));
      return false;
    } finally {
      setReleasing(null);
      // For all the rounds the caller says where the focus goes, once, when the last has answered.
      if (!ofAll) setHandedOverFor({ round: entry.versionId, ofAll });
    }
  };

  /** "Lås upp omgången" for what stands locked in the way: every round's lessons that are still the school's, one round after the other. A move is then allowed, and the reader asks again. */
  const unlockRounds = async () => {
    setMayMove(true);
    let refused: string | null = null;
    for (const entry of unreleased) if (!(await handOverRound(entry, true))) refused ??= entry.versionId;
    // Refused: the focus goes back to the button for all of them, and when a later round that went through has taken that button with it, to the button of the first round that was refused.
    setHandedOverFor({ round: refused ?? unreleased.at(-1)!.versionId, ofAll: true });
    // The proposal on the screen was made with the lessons locked: it says "locked" of lessons that no longer are, and the unlock has changed the board it was made on. The reader asks again.
    if (refused === null) show(null);
  };

  /** What the gateway warns of after a write, said as the board says it. Also from a round of a run that is otherwise quiet: nothing else on the screen says it. */
  const sayWarnings = (warnings: FillApplied["warnings"]) => toastWarnings(tEngine as unknown as MessageLookup, (count) => tCommon("andMore", { count }), warnings ?? []);

  /**
   * The write of a proposal, as Ta in does it and as each round of a run of passes does it (E21): the apply (under the school's question in Direkt), the hand-over when it was asked for (a second
   * write, after the first has committed, and no part of the Ta in: when it fails the lessons stand laid and locked, and the round says so and keeps its button), the toast with the Ångra of
   * this Ta in (not made `quiet`), and the lists read again. What it returns is the round's entry for the run's history; it throws what the apply threw.
   */
  const writeProposal = async (target: FillProposal, name: string | null, place: { at: number; passed: number }, quiet = false) => {
    const write = () => {
      setWriting(true);
      return applyFill(target, name ?? undefined);
    };
    const answer = await (guard ? guard(write) : write());
    if (lastTakenToast !== undefined) toast.dismiss(lastTakenToast);
    sayWarnings(answer.warnings);
    const movedNow = answer.moved?.length ?? 0;
    const ids = [...answer.laid.map((laid) => laid.lessonId), ...(answer.moved ?? [])];
    let handed: FillReleased | null = null;
    if (handOver && ids.length > 0) {
      try {
        handed = await releaseFill(target.academicYearId, ids);
      } catch (failure) {
        toast.error(`${t("handOverFailed")} ${handOverReason(failure)}`);
      }
    }
    const after = handed?.after ?? answer.after;
    const entry = { at: place.at, passed: place.passed, versionId: answer.versionId, laid: answer.laid.length, asked: target.asked, moved: movedNow, ...(after ? { after } : {}), ids, ...(handed !== null ? { released: true } : {}) };
    if (!quiet) {
      lastTakenToast = toast.success(
        handed !== null
          ? movedNow > 0
            ? t("takenMovedHandedOver", { count: answer.laid.length, moved: movedNow })
            : t("takenHandedOver", { count: answer.laid.length })
          : movedNow > 0
            ? t("takenMoved", { count: answer.laid.length, moved: movedNow })
            : t("taken", { count: answer.laid.length }),
        {
          description: handed !== null && handed.kept.length > 0 ? `${t("takenNote")} ${t("handOverKept", { count: handed.kept.length })}` : t("takenNote"),
          duration: UNDO_TOAST_MS,
          action: { label: t("undo"), onClick: () => void takeBack(entry) },
        },
      );
    }
    for (const key of [TRAY_KEY, "masterLessons", "calendarLessons", "teacherLessons", "scheduleVersions"]) void queryClient.invalidateQueries({ queryKey: [key] });
    return { entry, handed };
  };

  /** What a refused or failed write is said as, and what it leaves stale: the proposal on the screen, and the board the page has read. */
  const sayWriteFailure = (failure: unknown, ofRun: boolean) => {
    const found = fillFailureOf(failure);
    if (found.kind === "UNKNOWN") {
      // No answer: what was written, if anything, is on the board, and the proposal is no picture of it. The board is read again, and the reader asks again.
      show(null);
      setAnswer(null);
      readBoardAgain();
      setError({ text: t(ofRun ? "errors.unknownRound" : "errors.unknown"), stale: true });
    } else if (found.kind === "STALE" || found.kind === "REFUSED") {
      // The schedule is not the one the proposal was made on: the board is read again too, or the next proposal is drawn over lessons it does not show.
      show(null);
      // What the engine said of that week goes with it: "Ta in tar in det" is no sentence to leave beside a proposal that is gone.
      setAnswer(null);
      readBoardAgain();
      setError({ text: found.kind === "STALE" ? (found.rules ? t("errors.staleRules") : t("errors.stale")) : t("errors.refused"), stale: true });
    } else {
      setError({ text: apiErrorText(failure, tCommon), stale: false });
    }
  };

  const take = async () => {
    if (!proposal || phase !== "idle") return;
    // A proposal is a round of the run only while it was made for the round at hand: one made for a class, and left standing when the reader chose the school, is taken in as the
    // single proposal it was, and is no round 1 (g689 F6).
    const request_ = request();
    const ofThisRound = request_ !== null && proposedFor === selectionOf(request_);
    setPhase("taking");
    onTaking?.(true);
    setError(null);
    try {
      const { entry } = await writeProposal(proposal, versionName, { at, passed });
      show(null);
      setAnswer(null);
      onApplied?.();
      // A run goes on to its next round, so the dialog stays; a single proposal is done.
      // Started here too: what Fråga motorn laid can be taken in before any round was proposed.
      if (inRounds && ofThisRound) {
        setRun((current) => {
          const base = current?.key === runKey ? current : { key: runKey, rounds, planned: rounds.length, passAt: 0, at: 0, passed: 0, taken: [] };
          return { ...base, ...onward(base, Math.max(0, entry.asked - entry.laid)), taken: [...base.taken, entry] };
        });
        setRoundMoved((count) => count + 1);
      } else onClose();
    } catch (failure) {
      // The reader said no to the question before a change in Direkt: the proposal stands as it was, and nothing is said.
      if (declined?.(failure)) return;
      sayWriteFailure(failure, inRounds);
    } finally {
      onTaking?.(false);
      setWriting(false);
      setPhase("idle");
    }
  };

  /**
   * LÄGG DET SOM BLEV ÖVER, PASS FÖR PASS (E21). What *Föreslå det som blev över* does, round after round and pass after pass, until a pass lays nothing (lib/fill-passes.ts): each round is asked of
   * the tray as it stands, shown to nobody, and taken in by the Ta in above, with a version of its own, the judge of the gateway, the question before a change in Direkt and an Ångra of its own, as the
   * reader's choices stand (får flytta and its cap, and Lås upp omgången). The dialog stays while it goes, and a write is never cut: Avbryt is read between the steps, lets go of a question on its way,
   * and leaves what was taken in laid. The scope is the run's own (the whole school or the year); the reader sees the sum, and the Ångra of the last round is the one the history offers, one at a time.
   */
  const layPasses = async () => {
    if (running === null || phase !== "idle" || !leftOverNext) return;
    cancelPasses.current = false;
    letGo();
    setPhase("taking");
    onTaking?.(true);
    setError(null);
    setAnswer(null);
    setPassesDone(null);
    show(null);
    if (mayMove) setCap(String(capNumber));
    const moving = mayMove ? { mayMove: { max: capNumber } } : {};
    const named = (list: readonly TrayBrick[]) => list.map(({ postId, teacherId, minutes, nth }) => ({ postId, teacherId, minutes, nth }));
    // The tray as it stands now: a Ta in renumbers what is left, so every plan and every round reads it afresh. A tray that cannot be read ends the run, and says so as a question that failed.
    const readFresh = async (): Promise<BoardTray> => {
      const fresh = await queryClient.fetchQuery({ queryKey: [TRAY_KEY, yearId, revision, "grades"], queryFn: () => fetchTray(yearId, { withGrades: true }), staleTime: 0 });
      if (fresh === null) throw new PassesProposeFailed();
      return fresh;
    };
    const spansOf = (fresh: BoardTray) => new Map(fresh.groups.map((group) => [group.studentGroupId, spanOfGroup(group.gradeSpan, groupById.get(group.studentGroupId)?.gradeLevel)]));
    const leftOf = (fresh: BoardTray) => {
      const spans_ = spansOf(fresh);
      return layableAmong(fresh.bricks, (brick) => scope !== "GRADE" || holdsYear(spans_.get(brick.studentGroupId), Number(chosenGrade)));
    };
    // The rounds of the run so far and of its passes, indexed as the history's `at` is, so that the Ångra of a round steps the run back to it.
    const all: FillRound[] = [...running.rounds];
    let passAt = all.length;
    let passOf = 0;
    let lastPassed = 0;
    let firstRefusal: { pass: number; round: number; reason: string } | null = null;
    let lastBody: FillRequest | null = null;
    const ports: FillPassPorts<FillProposal> = {
      cancelled: () => cancelPasses.current || !mounted.current,
      // A write the check refused, or that the board had changed under, wrote nothing: the round is left as it was and the others go on (a changed board is read again). The check's no and a changed board
      // are two things and are told as two. Anything else ends the run.
      recover: (failure) => {
        const kind = fillFailureOf(failure).kind;
        if (kind === "STALE") readBoardAgain();
        return kind === "REFUSED" ? "REFUSED" : kind === "STALE" ? "CHANGED" : null;
      },
      step: (now) => setPassing(now),
      plan: async () => {
        const fresh = await readFresh();
        const spans_ = spansOf(fresh);
        const groups_ = new Map([...spans_].map(([id, span]) => [id, { name: groupById.get(id)?.name ?? "", gradeLevel: scope === "GRADE" ? Number(chosenGrade) : (span?.max ?? null) }]));
        const planned = planRounds(leftOf(fresh), groups_, FILL_MAX_BRICKS);
        passAt = all.length;
        passOf = planned.length;
        all.push(...planned);
        return planned;
      },
      propose: async (round_, passed_) => {
        const fresh = await readFresh();
        // Avbryt pressed while the tray was read: no question is asked (`asking` held the one before, which its abort did not reach).
        if (cancelPasses.current || !mounted.current) return null;
        const list = bricksOfRound(round_, leftOf(fresh), FILL_MAX_BRICKS, passed_);
        if (list.length === 0) return null;
        const controller = new AbortController();
        asking.current = controller;
        const body: FillRequest = { academicYearId: yearId, scope: "BRICKS", bricks: named(list), ...moving };
        let answer_: FillProposal | null;
        try {
          answer_ = await proposeFill(body, controller.signal);
        } catch (failure) {
          // Let go by Avbryt: the question is no one's, and the run is over at its next step.
          if (controller.signal.aborted) return null;
          throw failure;
        }
        if (controller.signal.aborted) return null;
        if (answer_ === null) throw new PassesProposeFailed();
        lastBody = body;
        lastPassed = passed_;
        return { proposal: answer_, asked: answer_.asked, placed: answer_.placed.length };
      },
      take: async (answer_, place) => {
        const index = passAt + place.round - 1;
        try {
          const { entry } = await writeProposal(answer_.proposal, versionNameOf(lastBody ?? request()!, all[index] ?? null, all), { at: index, passed: lastPassed }, true);
          entries.push({ ...entry, passAt, passOf });
          return { laid: entry.laid, moved: entry.moved };
        } catch (failure) {
          // A round the check refused (or the board changed under) is counted by the run; what the person is told is which one it was, and why, as a refused Ta in says it.
          const kind = fillFailureOf(failure).kind;
          if (firstRefusal === null && kind === "REFUSED") firstRefusal = { pass: place.pass, round: place.round, reason: apiErrorText(failure, tCommon) };
          throw failure;
        }
      },
    };
    const entries: FillRun["taken"] = [];
    try {
      const result = await runFillPasses(ports, FILL_PASSES_MAX);
      // What was taken in stands, whatever ended the run: the history has each round, and the run is at its end.
      if (entries.length > 0 || all.length > running.rounds.length) {
        setRun((current) => {
          const base = current?.key === runKey ? current : running;
          return { ...base, rounds: all, at: all.length, passed: 0, passAt: Math.max(passAt, base.passAt), taken: [...base.taken, ...entries] };
        });
        setRoundMoved((count) => count + 1);
      }
      if (entries.length > 0) {
        onApplied?.();
        const last = entries[entries.length - 1]!;
        if (lastTakenToast !== undefined) toast.dismiss(lastTakenToast);
        // Handed over as they were laid (the box was ticked, and every round's hand-over went through): not "låste", which is what they are not.
        const handedOver = entries.every((one) => one.released === true);
        lastTakenToast = toast.success(t(handedOver ? "passesToastHandedOver" : "passesToast", { laid: result.laid, passes: result.passes, tookIn: result.tookIn }), {
          description: t("passesToastNote"),
          duration: UNDO_TOAST_MS,
          action: { label: t("undo"), onClick: () => void takeBack(last) },
        });
      }
      if (mounted.current) {
        // The reader said no to the question before a change in Direkt: what was taken in stands, nothing more is said of an error (there is none), and the run is said to have been stopped.
        const said = result.stopped === "FAILED" && declined?.(result.failure) ? "CANCELLED" : result.stopped;
        setPassesDone({ passes: result.passes, tookIn: result.tookIn, refused: result.refused, changed: result.changed, laid: result.laid, moved: result.moved, stopped: said, ...(firstRefusal !== null ? { firstRefusal } : {}) });
        if (said === "FAILED") {
          if (result.failure instanceof PassesProposeFailed) setError({ text: t("errors.proposeFailed"), stale: false });
          // A write whose answer did not come may have written (the board is read again, and the version before is in Versioner); a question or a reading of the tray that failed wrote nothing, and is said as
          // what it is.
          else if (result.failedAt === "TAKE") sayWriteFailure(result.failure, true);
          else setError({ text: apiErrorText(result.failure, tCommon), stale: false });
        }
      }
    } finally {
      onTaking?.(false);
      setWriting(false);
      setPassing(null);
      setPhase("idle");
    }
  };

  /** Avbryt on a run of passes: the question on its way is let go, a write that is on its way is finished, and the run ends at its next step. */
  const stopPasses = () => {
    cancelPasses.current = true;
    asking.current?.abort();
  };

  const figures = proposal ? fillFigures(proposal) : null;
  // The subjects of the bricks left because the school's rule for them names no room that will do: said on that line, with where the rule is mended (g530 L-6).
  const lockedSubjects = proposal
    ? [...new Set(proposal.left.filter((entry) => entry.reason === "LOCK_NO_ROOM").flatMap((entry) => subjectById.get(entry.subjectId)?.name ?? []))].sort((a, b) => a.localeCompare(b, "sv"))
    : [];
  // The classes that have no lunch break before the proposal lays anything, by name and weekday: said, since Generera is refused for them whatever is laid.
  const noBreakAll = proposal?.classesWithoutBreak ?? [];
  const noBreakNamed = noBreakAll
    .slice(0, NO_BREAK_SHOWN)
    .map((entry) => `${entry.className} (${tDays(String(entry.dayOfWeek))}${entry.periodFrom ? ` ${entry.periodFrom}–${entry.periodTo}` : ""}${entry.also ? t("noBreakAlso", { also: entry.also }) : ""})`)
    .join(", ");
  // The classes past the four named are counted, not left out: a school with more has more to mend than a notice says, and the notice must not say it is four.
  const noBreakBefore = noBreakAll.length > NO_BREAK_SHOWN ? `${noBreakNamed} ${t("noBreakMore", { count: noBreakAll.length - NO_BREAK_SHOWN })}` : noBreakNamed;
  /** The move round was asked for and a brick it could try was left all the same: it found no way, or the cap was spent. */
  // The rounds whose lessons are still locked and the school's, which the dialog can unlock; and the left bricks that have a time only locked lessons hold.
  const unreleased = run?.taken.filter((entry) => !entry.released && entry.ids.length > 0) ?? [];
  const locked = proposal !== null && proposal.answeredBy === "FILL" ? heldByLocks(proposal.left, new Set(unreleased.flatMap((entry) => entry.ids))) : { ofRounds: 0, others: 0 };
  const blockedText = (time: FillBlockedTime) =>
    t("blockedAt", {
      day: tDays(String(time.dayOfWeek)),
      time: clockOf(time.startMinutes),
      by: time.by.map((blocker) => t("blocker", { lesson: labelOf(blocker.subjectId, blocker.studentGroupId), what: blocker.what, state: blocker.lessonId === null ? "PROPOSED" : blocker.locked ? "LOCKED" : "FREE" })).join(", "),
    });
  /** The brick of Att lägga that a left brick is, for the question of its chain: the part (the post, the teacher and the length) is what a brick is told by. */
  const trayBrickOf = (entry: { postId: string; teacherId: string | null; minutes: number }): TrayBrick | undefined =>
    tray?.bricks.find((brick) => brick.cannotPlace === null && brick.postId === entry.postId && brick.teacherId === entry.teacherId && brick.minutes === entry.minutes);
  const movedNoWay = askedToMove !== null && proposal !== null && proposal.left.some((entry) => entry.reason === "NO_FREE_START" || entry.reason === "NO_ROOM" || entry.reason === "JUDGE");
  const reasonCounts = figures ? REASONS.flatMap((reason) => (figures.byReason[reason] ? [[reason, figures.byReason[reason]!] as const] : [])) : [];
  /** What the judge said of a place the engine laid, in the sentence the page has for a refused hand edit. */
  const refusalText = (refusal: { reason: string; params: Record<string, unknown> } | undefined): string => {
    if (!refusal) return "";
    const flat: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(refusal.params ?? {})) if (typeof value === "string" || typeof value === "number") flat[key] = value;
    return apiErrorText(new ApiError(409, "", "MASTER_LESSON_REFUSED", { ...flat, reason: refusal.reason }), tCommon);
  };
  /** The answer, while the reader has the selection it was given for. */
  const shown = answer !== null && answeredFor !== null && answeredFor === (request() === null ? null : selectionOf(request()!)) ? answer : null;
  /** How many bricks the engine was asked about: those of the scope the tray could lay, less the ones the question held where the fill put them. */
  const askedOfEngine = shown ? Math.max(0, shown.asked - shown.left.length - shown.holding.length - shown.notAsked.length) : 0;
  /** The engine was put no question: every brick of the scope was one the tray could not lay or one the question could not name, and so "lade 0 lektioner" would say that it was asked and found nothing (g572 L-3). */
  const engineAskedNothing = shown !== null && shown.outcome === "LAID" && (shown.status === "NOT_ASKED" || (askedOfEngine === 0 && shown.placed.length + shown.refused.length === 0));
  /** What the choices of scope are described by: the note of what Ta in takes, and the warning when the selection is more than that (g577 L-7). */
  const limitIds = !inRounds && scopeLeft > FILL_MAX_BRICKS ? "fill-take-in-limit fill-too-many" : "fill-take-in-limit";
  const engineText = (sentence: Parameters<typeof engineMessage>[1]) => engineMessage(tEngine as unknown as MessageLookup, sentence);
  /** What the fill left that a question to the engine is about: a brick the tray cannot lay (a block's, a post with no teacher) is not. */
  const leftOverCount = proposal !== null && proposal.answeredBy === "FILL" ? proposal.left.filter((entry) => entry.reason !== "BLOCK" && entry.reason !== "NO_TEACHER").length : 0;

  return (
    // While Ta in is on its way the dialog stays (Escape, the X): closing it would not take the write back, and a failure would be said to nobody. Escape while a run of passes goes is Avbryt (g769b L4):
    // the run ends at its next step, and a write on its way is finished.
    <Dialog
      open={open}
      modal={false}
      onOpenChange={(next) => {
        if (next) return;
        if (phase === "taking") {
          if (passing !== null) stopPasses();
          return;
        }
        discard();
        onClose();
      }}
    >
      <DialogContent
        className="bottom-4 left-4 right-4 top-auto max-h-[55dvh] w-auto max-w-none translate-x-0 translate-y-0 sm:left-auto sm:max-h-[calc(100dvh-2rem)] sm:w-96"
        closeDisabled={phase === "taking"}
        onInteractOutside={(event) => event.preventDefault()}
        data-fill-dialog=""
      >
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        {left === 0 && tray ? <p className="text-sm font-medium">{t("nothingLeft")}</p> : null}
        {trayLoading ? <p className="text-sm text-muted-foreground">{tTray("loading")}</p> : null}
        {trayFailed && !tray ? (
          <Notice tone="warning" action={<Button size="sm" variant="outline" onClick={() => void readTrayAgain()}>{tTray("retry")}</Button>}>
            {tTray("failed")}
          </Notice>
        ) : null}

        {/* Fråga motorn's Avbryt (g572 L-6; here since E21, g769 L9): the question takes 20 to 45 seconds and has no other way out than the dialog's own X, and the fieldset below is disabled while it goes, which would
            disable a button in it with it: it could be neither pressed nor reached by Tab. Outside it, and given the focus when the question is asked. */}
        {phase === "engine" ? (
          <div className="flex items-center gap-2 text-sm">
            <Button ref={cancelAskButton} type="button" size="sm" variant="outline" className="min-h-11" onClick={cancelAsking}>
              {tCommon("cancel")}
            </Button>
          </div>
        ) : null}
        {/* A run of passes (E21): Avbryt and the line of how far it has come, and then of how it ended. Outside the fieldset below, which is disabled while the run goes and would disable the button with it, and drawn also when the run laid the last brick (the fieldset is gone then). */}
        {passing !== null ? (
          <div className="flex items-center gap-2 text-sm">
            <Button ref={stopButton} type="button" size="sm" variant="outline" className="min-h-11" onClick={stopPasses}>
              {tCommon("cancel")}
            </Button>
          </div>
        ) : null}
        {/* A live region of its own that is on the page before it has anything to say, and no role: the dialog has a status line already, which other lines are read by. */}
        <div aria-live="polite" className="text-sm empty:hidden">
          {passing !== null ? <p className="font-medium">{t("passesRunning", { ...passing, max: FILL_PASSES_MAX })}</p> : null}
          {passing === null && passesDone !== null ? (
            <p ref={passesLine} tabIndex={-1} data-fill-passes-done className="font-medium outline-none">
              {t("passesSummary", { laid: passesDone.laid, passes: passesDone.passes, tookIn: passesDone.tookIn, moved: passesDone.moved })} {passesDone.refused > 0 ? `${t("passesRefused", { refused: passesDone.refused })} ` : ""}{passesDone.changed > 0 ? `${t("passesChanged", { changed: passesDone.changed })} ` : ""}{passesDone.firstRefusal ? `${t("passesRefusedFirst", passesDone.firstRefusal)} ` : ""}{t(`passesStopped.${passesDone.stopped}`, { max: FILL_PASSES_MAX })}
            </p>
          ) : null}
        </div>

        {left > 0 ? (
          <fieldset className="grid gap-1 text-sm" disabled={phase !== "idle"}>
            <legend className="mb-1 font-medium">{t("scopeLegend")}</legend>
            {bricks.length > 0 ? (
              <label className="flex min-h-9 items-center gap-2">
                <input type="radio" name="fill-scope" checked={scope === "BRICKS"} onChange={() => setScope("BRICKS")} aria-describedby={limitIds} />
                {t("scopeBricks", { count: bricks.length })}
              </label>
            ) : null}
            <label className="flex min-h-9 items-center gap-2">
              <input type="radio" name="fill-scope" checked={scope === "CLASS"} onChange={() => setScope("CLASS")} aria-describedby={limitIds} />
              {t("scopeClass")}
            </label>
            {scope === "CLASS" ? (
              <NativeSelect aria-label={t("classLabel")} className="ml-6 h-11 w-auto" value={chosenClass} onChange={(event) => setClassId(event.target.value)}>
                {classes.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {t("classOption", { name: entry.name, count: entry.left })}
                  </option>
                ))}
              </NativeSelect>
            ) : null}
            {grades.length > 0 ? (
              <label className="flex min-h-9 items-center gap-2">
                <input type="radio" name="fill-scope" checked={scope === "GRADE"} onChange={() => setScope("GRADE")} aria-describedby={limitIds} />
                {t("scopeGrade")}
              </label>
            ) : null}
            {scope === "GRADE" ? (
              <NativeSelect aria-label={t("gradeLabel")} className="ml-6 h-11 w-auto" value={chosenGrade} onChange={(event) => setGrade(event.target.value)}>
                {grades.map(([value, count]) => (
                  <option key={value} value={value}>
                    {t("gradeOption", { grade: value, count })}
                  </option>
                ))}
              </NativeSelect>
            ) : null}
            <label className="flex min-h-9 items-center gap-2">
              <input type="radio" name="fill-scope" checked={scope === "SCHOOL"} onChange={() => setScope("SCHOOL")} aria-describedby={limitIds} />
              {t("scopeSchool", { count: left })}
            </label>
            <p id="fill-take-in-limit" className="text-xs text-muted-foreground">{t("takeInLimit", { max: FILL_MAX_BRICKS })}</p>
            {!inRounds && scopeLeft > FILL_MAX_BRICKS ? (
              <Notice tone="warning" role="status" id="fill-too-many">
                {t(scope === "BRICKS" ? "tooManyMarked" : "tooManyForTakeIn", { count: scopeLeft, max: FILL_MAX_BRICKS })}
              </Notice>
            ) : null}
            {inRounds && running === null ? (
              <Notice tone="neutral" role="status">
                {t("roundsPlan", { count: scopeBricks.length, rounds: rounds.length })}
              </Notice>
            ) : null}
            {inRounds && round !== null ? (
              <p ref={roundLine} tabIndex={-1} className="font-medium outline-none">
                {roundBricks.length === 0
                  ? t("roundEmpty", { at: at + 1, of: rounds.length })
                  : at >= planned
                    ? t("leftOverRound", { at: at - (running?.passAt ?? planned) + 1, of: rounds.length - (running?.passAt ?? planned), count: roundBricks.length })
                    : t(round.grade === null ? "roundNoGrade" : "roundOfGrade", { at: at + 1, of: rounds.length, grade: round.grade ?? 0, count: roundBricks.length })}
              </p>
            ) : null}
            <label className="mt-1 flex min-h-9 items-center gap-2 font-medium">
              <input type="checkbox" name="fill-may-move" checked={mayMove} onChange={(event) => setMayMove(event.target.checked)} aria-describedby="fill-may-move-hint" />
              {t("mayMove")}
            </label>
            <p id="fill-may-move-hint" className="ml-6 text-xs text-muted-foreground">
              {t("mayMoveHint")}
            </p>
            {mayMove ? (
              <label className="ml-6 flex min-h-9 items-center gap-2">
                {t("mayMoveMax")}
                <Input type="number" inputMode="numeric" min={1} max={FILL_MAY_MOVE_MAX} step={1} className="h-11 w-20" value={cap} onChange={(event) => setCap(event.target.value)} onBlur={() => setCap(String(capNumber))} />
              </label>
            ) : null}
            <label className="mt-1 flex min-h-9 items-center gap-2 font-medium">
              <input type="checkbox" name="fill-hand-over" checked={handOver} onChange={(event) => setHandOver(event.target.checked)} aria-describedby="fill-hand-over-hint" />
              {t("handOver")}
            </label>
            <p id="fill-hand-over-hint" className="ml-6 text-xs text-muted-foreground">
              {t("handOverHint")}
            </p>
            <div>
              <Button type="button" size="sm" className="min-h-11" onClick={() => (leftOverNext ? proposeLeftOver() : void propose())} disabled={phase !== "idle" || (!leftOverNext && request() === null) || (inRounds && trayFetching)} data-writes="SCHEMALAGGNING DRIFT">
                {phase === "asking" ? <Loader2 className="animate-spin" /> : null}
                {phase === "asking" ? t("proposing") : proposal ? t("proposeAgain") : !inRounds ? t("propose") : round !== null ? (at >= planned ? t("proposeLeftOver") : t("proposeRound", { at: at + 1, of: rounds.length })) : t("proposeLeftOver")}
              </Button>
              {running !== null && round !== null ? (
                <Button type="button" size="sm" variant="ghost" className="ml-2 min-h-11" onClick={skipRound} disabled={phase !== "idle"}>
                  {roundBricks.length === 0 ? t("nextRound") : t("skipRound")}
                </Button>
              ) : null}
              {/* Pass on pass in one press (E21): what the button above does, taken in as it goes, until a pass lays nothing. */}
              {leftOverNext ? (
                <Button type="button" size="sm" variant="outline" className="ml-2 min-h-11" onClick={() => void layPasses()} disabled={phase !== "idle" || trayFetching} aria-describedby="fill-passes-hint" data-writes="SCHEMALAGGNING DRIFT">
                  {passing !== null ? <Loader2 className="animate-spin" /> : null}
                  {t("layPasses")}
                </Button>
              ) : null}
            </div>
            {leftOverNext ? (
              <p id="fill-passes-hint" className="text-xs text-muted-foreground">
                {t("layPassesHint", { max: FILL_PASSES_MAX })}
              </p>
            ) : null}
            <div className="grid gap-1">
              <div>
                <Button ref={askButton} type="button" size="sm" variant="outline" className="min-h-11" onClick={() => void askTheEngine(false)} disabled={phase !== "idle" || request() === null || askLeft > ASK_MAX_BRICKS} aria-describedby="fill-ask-hint" data-writes="SCHEMALAGGNING DRIFT">
                  {phase === "engine" ? <Loader2 className="animate-spin" /> : null}
                  {phase === "engine" ? t("askingEngine") : t("ask")}
                </Button>
              </div>
              <p id="fill-ask-hint" className="text-xs text-muted-foreground">
                {phase === "engine" ? t("askingHint") : askLeft > ASK_MAX_BRICKS ? t("askTooMany", { count: askLeft, max: ASK_MAX_BRICKS }) : askLeft > ASK_WARN_BRICKS ? t("askSlow", { count: askLeft, seconds: ASK_SECONDS }) : t("askHint", { seconds: ASK_SECONDS })}
              </p>
            </div>
          </fieldset>
        ) : null}

        {/* The run's history and the Ångra of its last round stay while the run does, also when the reader has chosen another scope or the year it was of has no brick left (and so is no longer in the list): */}
        {run !== null && run.taken.length > 0 ? (
          <div className="grid gap-1 text-sm">
            <ul className="list-none text-muted-foreground">
              {run.taken.map((entry) => (
                <li
                  key={entry.versionId}
                  tabIndex={-1}
                  ref={(element) => {
                    if (element) roundLines.current.set(entry.versionId, element);
                    else roundLines.current.delete(entry.versionId);
                  }}
                  className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {t(entry.at < run.planned ? "roundTaken" : "leftOverTaken", { at: entry.at + 1, laid: entry.laid, asked: entry.asked })}
                  {entry.released ? (
                    <span> {t("roundHandedOver")}</span>
                  ) : entry.ids.length > 0 ? (
                    <Button
                      ref={(element) => {
                        if (element) unlockButtons.current.set(entry.versionId, element);
                        else unlockButtons.current.delete(entry.versionId);
                      }}
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="ml-2 min-h-11"
                      onClick={() => void handOverRound(entry)}
                      disabled={releasing !== null || restoring || phase !== "idle"}
                      aria-describedby="fill-hand-over-round-hint"
                      data-writes="SCHEMALAGGNING DRIFT"
                    >
                      {releasing === entry.versionId ? <Loader2 className="animate-spin" /> : null}
                      {t(entry.at < run.planned ? "handOverRound" : "handOverLeftOver", { at: entry.at + 1 })}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
            {run.taken.some((entry) => !entry.released && entry.ids.length > 0) ? (
              <p id="fill-hand-over-round-hint" className="text-xs text-muted-foreground">
                {t("handOverRoundHint")}
              </p>
            ) : null}
            {running !== null && round === null ? <p ref={roundLine} tabIndex={-1} role="status" className="font-medium outline-none">{t("roundsDone", { laid: running.taken.reduce((sum, entry) => sum + entry.laid, 0), left: scopeBricks.length })}</p> : null}
            {(() => {
              // Only the last round's Ångra is offered, only with what its Ta in left the year as, and the reader is asked first with the numbers.
              const last = run.taken.at(-1)!;
              const planned_ = last.at < run.planned;
              if (last.after === undefined) return null;
              if (changed === last.versionId)
                return (
                  <Notice tone="warning" role="status">
                    {t("undoChanged")}
                  </Notice>
                );
              if (asked === last.versionId)
                return (
                  <div role="group" aria-labelledby="fill-undo-round-ask">
                    <p id="fill-undo-round-ask" className="font-medium">
                      {t(planned_ ? "undoRoundAsk" : "undoLeftOverAsk", { at: last.at + 1, laid: last.laid, moved: last.moved })}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-2">
                      <Button ref={confirmUndo} type="button" size="sm" className="min-h-11" onClick={() => void takeBack(last)} disabled={restoring || phase !== "idle"} data-writes="SCHEMALAGGNING DRIFT">
                        {t("undoYes")}
                      </Button>
                      <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => setAsked(null)}>
                        {t("undoNo")}
                      </Button>
                    </div>
                  </div>
                );
              return (
                <div>
                  <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => setAsked(last.versionId)} disabled={restoring || phase !== "idle"} aria-describedby="fill-undo-round-hint" data-writes="SCHEMALAGGNING DRIFT">
                    {restoring ? <Loader2 className="animate-spin" /> : null}
                    {t(planned_ ? "undoRound" : "undoLeftOver", { at: last.at + 1 })}
                  </Button>
                  <p id="fill-undo-round-hint" className="text-xs text-muted-foreground">{t("undoRoundHint")}</p>
                </div>
              );
            })()}
          </div>
        ) : null}

        {noTeacher.length > 0 ? (
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">{t("noTeacherTitle", { count: noTeacher.reduce((sum, post) => sum + post.count, 0) })}</summary>
            <p className="text-xs text-muted-foreground">{t("noTeacherHint")}</p>
            <ul className="mt-1 max-h-40 overflow-y-auto pl-1">
              {noTeacher
                .map((post) => ({ post, label: labelOf(post.subjectId, post.studentGroupId) }))
                .sort((a, b) => a.label.localeCompare(b.label, "sv"))
                .map(({ post, label }) => (
                  <li key={post.postId}>
                    <Link className="underline underline-offset-2" href={`/admin/requirements?year=${encodeURIComponent(yearId)}&post=${encodeURIComponent(post.postId)}`}>
                      {t("noTeacherLine", { lesson: label, count: post.count })}
                    </Link>
                  </li>
                ))}
            </ul>
          </details>
        ) : null}
        {inRounds && inBlocks > 0 ? <p className="text-xs text-muted-foreground">{t("blockBricks", { count: inBlocks })}</p> : null}
        {hasCards ? <p className="text-xs text-muted-foreground">{t("blockCards")}</p> : null}

        <div aria-live="polite" className="grid gap-2 text-sm">
          {figures && proposal ? (
            <>
              <p ref={resultLine} tabIndex={-1} role="status" className="font-medium outline-none">
                {figures.laid === 0
                  ? t("resultNone", { asked: figures.asked })
                  : (proposal.moved?.length ?? 0) > 0
                    ? t("resultMoved", { laid: figures.laid, asked: figures.asked, moved: proposal.moved.length })
                    : t("result", { laid: figures.laid, asked: figures.asked })}
              </p>
              {figures.laid > 0 ? <p className="text-muted-foreground">{drawFailed ? t("drawFailed") : t("drawn")}</p> : null}
              {noBreakBefore !== "" ? <p className="text-muted-foreground">{t("noBreakBefore", { classes: noBreakBefore })}</p> : null}
              {reasonCounts.length > 0 ? (
                <div>
                  <p className="font-medium">{t("leftTitle")}</p>
                  <ul className="list-disc pl-5 text-muted-foreground">
                    {reasonCounts.map(([reason, count]) => (
                      // The time ran out: a second proposal starts again from the first brick on the same schedule and runs out in the same place, so when something was laid the way on is to take it in first.
                      <li key={reason}>
                        {t(`reasons.${reason === "TIME" && proposal.placed.length > 0 ? (inRounds ? "TIME_TAKE_FIRST_ROUND" : "TIME_TAKE_FIRST") : reason}`, {
                          count,
                          subjects: lockedSubjects.length > 0 ? lockedSubjects.slice(0, LOCK_SUBJECTS_SHOWN).join(", ") : t("lockSubjectFallback"),
                          more: Math.max(0, lockedSubjects.length - LOCK_SUBJECTS_SHOWN),
                        })}
                      </li>
                    ))}
                  </ul>
                  {movedNoWay ? <p className="mt-1 text-muted-foreground">{t(proposal.moved.length >= (askedToMove ?? 0) ? "moveCapReached" : "moveNoWay", { max: askedToMove ?? 0 })}</p> : null}
                  {/* What the chain is not allowed to move (E15): said, with the way out, instead of an empty result. */}
                  {locked.ofRounds > 0 ? (
                    <Notice className="mt-1">
                      <p id="fill-unlock-rounds-hint">{proposal.placed.length === 0 && locked.ofRounds === proposal.left.length ? t("lockedAllInTheWay", { rounds: unreleased.length }) : t("lockedSomeInTheWay", { count: locked.ofRounds, rounds: unreleased.length })}</p>
                      <Button ref={roundsButton} type="button" size="sm" variant="outline" className="mt-1 min-h-11" onClick={() => void unlockRounds()} disabled={releasing !== null || restoring || phase !== "idle"} aria-describedby="fill-unlock-rounds-hint fill-hand-over-round-hint" data-writes="SCHEMALAGGNING DRIFT">
                        {releasing !== null ? <Loader2 className="animate-spin" /> : null}
                        {t("unlockRounds", { rounds: unreleased.length })}
                      </Button>
                    </Notice>
                  ) : locked.others > 0 ? (
                    <p className="mt-1 text-muted-foreground">{t("lockedOthersInTheWay", { count: locked.others })}</p>
                  ) : null}
                  {/* The bricks themselves, by the reason they were left for (E13 d): the ones "får flytta" can make room for have a box. */}
                  {REASONS.flatMap((reason) => {
                    const of = proposal.left.filter((entry) => shownReasonOf(entry) === reason);
                    if (of.length === 0 || ((reason === "TIME" || reason === "TIME_TRIED") && proposal.placed.length > 0)) return [];
                    const movable = FILL_MOVABLE_REASONS.includes(reason as never);
                    return [
                      <details key={reason} className="mt-1">
                        <summary className="cursor-pointer font-medium">{t("showLeft", { reason: t(`leftReasonName.${reason}`), count: of.length })}</summary>
                        <ul className="mt-1 max-h-48 list-none overflow-y-auto pl-1 text-muted-foreground">
                          {of.map((entry) => (
                            <li key={entry.key}>
                              {movable ? (
                                <label className="flex min-h-9 items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={pickedLeft.has(entry.key)}
                                    disabled={phase !== "idle"}
                                    onChange={(event) =>
                                      setPickedLeft((current) => {
                                        const next = new Set(current);
                                        if (event.target.checked) next.add(entry.key);
                                        else next.delete(entry.key);
                                        return next;
                                      })
                                    }
                                  />
                                  {t("leftLine", { lesson: labelOf(entry.subjectId, entry.studentGroupId), minutes: entry.minutes })}
                                </label>
                              ) : (
                                t("leftLine", { lesson: labelOf(entry.subjectId, entry.studentGroupId), minutes: entry.minutes })
                              )}
                              {/* Which rule shut the times the teacher and the class are free at: the room and the lessons in the way have their own words. */}
                              {stoppingRulesOf(entry).length > 0 ? <p className={cn("text-xs", movable && "pl-6")}>{t("stoppedBy", { rules: stoppingRulesOf(entry).map((rule) => t(`stoppingRules.${rule}`)).join(", ") })}</p> : null}
                              {entry.inTheWay ? <p className={cn("text-xs", movable && "pl-6")}>{t("inTheWay", { times: entry.inTheWay.map(blockedText).join("; ") })}</p> : null}
                              {/* The whole chain for each of the times (E19): what has to move, and where to, asked of Gör plats when the reader asks. */}
                              {entry.inTheWay && trayBrickOf(entry)
                                ? entry.inTheWay.map((time) => <FillChain key={`${time.dayOfWeek}-${time.startMinutes}`} yearId={yearId} revision={revision} brick={trayBrickOf(entry)!} time={time} roomName={roomName} />)
                                : null}
                            </li>
                          ))}
                        </ul>
                      </details>,
                    ];
                  })}
                  {pickedLeft.size > 0 ? (
                    <div className="mt-1">
                      <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={makeRoomForPicked} disabled={phase !== "idle" || proposal.placed.length + pickedLeft.size > FILL_MAX_BRICKS} aria-describedby="fill-make-room-hint" data-writes="SCHEMALAGGNING DRIFT">
                        {phase === "asking" ? <Loader2 className="animate-spin" /> : null}
                        {t("makeRoomPicked", { count: pickedLeft.size })}
                      </Button>
                      <p id="fill-make-room-hint" className="text-xs text-muted-foreground">{t("makeRoomPickedHint")}</p>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {proposal.placed.length > 0 ? (
                <details>
                  <summary className="cursor-pointer font-medium">{t("showPlaced", { count: proposal.placed.length })}</summary>
                  <ul className="mt-1 max-h-48 overflow-y-auto pl-1 text-muted-foreground">
                    {proposal.placed.map((entry) => (
                      <li key={entry.key}>
                        {t(entry.noRoom ? "placedLineNoRoom" : "placedLine", {
                          lesson: labelOf(entry.subjectId, entry.studentGroupId),
                          day: tDays(String(entry.dayOfWeek)),
                          from: clockOf(entry.startMinutes),
                          to: clockOf(entry.endMinutes),
                        })}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {(proposal.moved?.length ?? 0) > 0 ? (
                <details>
                  <summary className="cursor-pointer font-medium">{t("showMoved", { count: proposal.moved.length })}</summary>
                  <ul className="mt-1 max-h-48 overflow-y-auto pl-1 text-muted-foreground">
                    {proposal.moved.map((entry) => (
                      <li key={entry.lessonId}>
                        {t(entry.to.roomId !== entry.from.roomId && entry.to.roomId !== null ? "movedLineRoom" : "movedLine", {
                          lesson: labelOf(entry.subjectId, entry.studentGroupId),
                          fromDay: tDays(String(entry.from.dayOfWeek)),
                          fromStart: clockOf(entry.from.startMinutes),
                          fromEnd: clockOf(entry.from.endMinutes),
                          toDay: tDays(String(entry.to.dayOfWeek)),
                          toStart: clockOf(entry.to.startMinutes),
                          toEnd: clockOf(entry.to.endMinutes),
                        })}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              <p className="text-xs text-muted-foreground">{t(proposal.answeredBy === "ENGINE" ? "engineAnsweredBy" : "answeredBy")}</p>
            </>
          ) : null}
          {shown ? (
            <div className="grid gap-1">
              {shown.outcome === "LAID" ? (
                <p role="status" className="font-medium">
                  {engineAskedNothing ? t("engineNotAsked") : t("engineLaid", { laid: shown.placed.length + shown.refused.length })}
                </p>
              ) : null}
              {shown.notAsked.length > 0 ? (
                <div>
                  <p className="font-medium">{t("engineNotAskedTitle", { count: shown.notAsked.length })}</p>
                  <ul className="list-disc pl-5 text-muted-foreground">
                    {shown.notAsked.map((entry) => (
                      <li key={entry.brick.key}>{labelOf(entry.brick.subjectId, entry.brick.studentGroupId)}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {shown.outcome === "LAID" && shown.refused.length > 0 ? (
                <div>
                  <p className="font-medium">{t("engineRefusedTitle", { count: shown.refused.length })}</p>
                  <ul className="list-disc pl-5 text-muted-foreground">
                    {shown.refused.map((entry) => (
                      <li key={entry.brick.key}>{t("engineRefusedLine", { lesson: labelOf(entry.brick.subjectId, entry.brick.studentGroupId), reason: refusalText(entry.refusals[0]) })}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {shown.outcome === "IMPOSSIBLE" ? (
                <div>
                  <p role="status" className="font-medium">
                    {t("engineImpossible", { count: askedOfEngine })}
                  </p>
                  {shown.blockers.length > 0 ? (
                    <>
                      <p>{t("engineInTheWay")}</p>
                      <ul className="list-disc pl-5 text-muted-foreground">
                        {shown.blockers.map((entry) => (
                          <li key={entry.lessonId ?? entry.brickKey}>
                            {t(entry.lessonId === null ? "engineBlockerBrick" : "engineBlockerLine", {
                              lesson: labelOf(entry.subjectId, entry.studentGroupId),
                              day: tDays(String(entry.dayOfWeek)),
                              from: clockOf(entry.startMinutes),
                              to: clockOf(entry.endMinutes),
                            })}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                  {shown.conflicts.length > 0 ? (
                    <>
                      <p>{t("engineProofLines")}</p>
                      <ul className="list-disc pl-5 text-muted-foreground">
                        {shown.conflicts.map((entry, index) => (
                          <li key={`${entry.code ?? "line"}-${index}`}>{engineText(entry)}</li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </div>
              ) : null}
              {shown.outcome === "UNDECIDED" ? (
                <p role="status" className="font-medium">
                  {t("engineUndecided", { seconds: ASK_SECONDS })}
                </p>
              ) : null}
              {shown.stats.fixed > 0 ? <p className="text-xs text-muted-foreground">{t("engineKept", { count: shown.stats.fixed })}</p> : null}
            </div>
          ) : null}
          {error ? (
            <Notice tone="warning" role="alert">
              {error.text}
            </Notice>
          ) : null}
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          {proposal && proposal.placed.length > 0 ? (
            <Button type="button" className="min-h-11" onClick={() => void take()} disabled={phase !== "idle"} data-writes="SCHEMALAGGNING DRIFT">
              {phase === "taking" ? <Loader2 className="animate-spin" /> : null}
              {phase === "taking" ? (takingSeconds >= TAKING_SAYS_SECONDS_FROM ? t("takingFor", { seconds: takingSeconds }) : t("taking")) : t("take")}
            </Button>
          ) : null}
          {(proposal !== null && leftOverCount > 0 && proposal.answeredBy === "FILL" && !proposal.placed.some((entry) => entry.blockId !== undefined) && proposedFor === (request() === null ? null : selectionOf(request()!))) || shown?.outcome === "UNDECIDED" ? (
            <Button type="button" variant="outline" className="h-auto min-h-11 whitespace-normal" onClick={() => void askTheEngine(true)} disabled={phase !== "idle" || request() === null || askLeft > ASK_MAX_BRICKS} title={t("askLeftOverHint")} data-writes="SCHEMALAGGNING DRIFT">
              {t("askLeftOver")}
            </Button>
          ) : null}
          {proposal ? (
            <Button type="button" variant="outline" className="min-h-11" onClick={discard} disabled={phase !== "idle"}>
              {t("discard")}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
