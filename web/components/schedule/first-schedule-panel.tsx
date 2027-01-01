"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Notice } from "@/components/ui/notice";
import { apiErrorText } from "@/lib/api-error-text";
import { handWorkOf, stoppingRulesOf } from "@/lib/board-fill";
import { DirectReachDeclined, type DirectReachChange } from "@/lib/direct-reach";
import {
  continueFirstSchedule,
  FIRST_SCHEDULE_BUTTON,
  firstScheduleKey,
  isActive,
  leftRows,
  readInstant,
  rememberClosed,
  runInstant,
  startFirstSchedule,
  stopFirstSchedule,
  undoFirstSchedule,
  type FirstScheduleRun,
  type LeftRow,
  type RunPhase,
} from "@/lib/first-schedule";
import { HandbookSectionLink } from "@/components/handbook-section-link";
import { FirstScheduleBefore } from "@/components/schedule/first-schedule-before";
import { LeftNext } from "@/components/schedule/first-schedule-next";
import { brickKey, fetchTray } from "@/lib/board-tray";
import { FIRST_SCHEDULE_SECTION } from "@/lib/handbook";
import { useFirstSchedule } from "@/lib/use-first-schedule";
import { useHandWorkAsk } from "@/lib/use-hand-work-ask";

/*
 * LÄGG ETT FÖRSTA SCHEMA, THE PANEL (F1c): under the board's toolbar, fetched when it is first opened. It starts a run, says where a going one is, stops it, continues it,
 * undoes it and lists what it left, by class. The run is the gateway's: the panel holds nothing of it that a reload or another computer would lose.
 *
 * The state is said to a screen reader in one polite line that changes with the phase and the end, never with a round or a count of lessons, which would speak every few seconds.
 * A button that goes when it is pressed leaves the focus to the panel's heading; closing the panel leaves it to the toolbar's button.
 *
 * Before a start it says what stops the run or makes it worse (first-schedule-before.tsx); after one, what comes next for each thing left (first-schedule-next.tsx, G1).
 */

const BOARD_READS = ["boardTray", "masterLessons", "calendarLessons", "teacherLessons", "scheduleVersions"];

/** The errors the panel words itself for a run that was broken off; the row keeps a code and never a sentence in the reader's language. */
const BROKEN = ["FIRST_SCHEDULE_ABANDONED", "FIRST_SCHEDULE_INTERRUPTED", "FIRST_SCHEDULE_BOARD_BUSY", "FIRST_SCHEDULE_FAILED", "DIRECT_REACH_UNANSWERED"] as const;

type Guard = <T>(run: () => Promise<T>, options?: { change?: DirectReachChange; academicYearId?: string }) => Promise<T>;

export interface FirstSchedulePanelProps {
  yearId: string;
  /** The year the panel speaks of, by name: the board can be switched with the panel open. */
  yearName: string;
  /** False for a reader who may not write the board (the läsare): the panel says, and offers nothing. */
  writable: boolean;
  groupById: ReadonlyMap<string, { name: string }>;
  subjectById: ReadonlyMap<string, { name: string }>;
  /** Shows the class's week on the board. */
  onShowGroup: (groupId: string) => void;
  /** Opens Att lägga on this brick, with its form. */
  onOpenBrick: (brick: { key: string; groupId: string }) => void;
  onClose: () => void;
  /** The question before a change in Direkt that reaches families (lib/use-direct-reach-ask.tsx). */
  guard: Guard;
  /** *Ångra allt* restored the week: the page's undo steps and selection are of another week. */
  onRestored: () => void;
}

export function FirstSchedulePanel(props: FirstSchedulePanelProps) {
  const { yearId, yearName, onClose } = props;
  const t = useTranslations("firstSchedule");
  const locale = useLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = () => heading.current?.focus({ preventScroll: true });
  const query = useFirstSchedule(yearId);
  const run = query.data;
  /** The reader asked to start over while an ended run is shown. */
  const [again, setAgain] = useState<string | null>(null);
  const startOver = run != null && again === `${run.id}:${run.attempt}`;

  return (
    <section id="first-schedule" aria-labelledby="first-schedule-title" className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 ref={heading} tabIndex={-1} id="first-schedule-title" className="text-base font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {t("title")}
          </h2>
          <p className="text-xs text-muted-foreground">{t("year", { year: yearName })}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8"
          aria-label={t("close")}
          onClick={() => {
            if (run) rememberClosed(run);
            // The button that opened the panel, which stays in the toolbar.
            document.getElementById(FIRST_SCHEDULE_BUTTON)?.focus();
            onClose();
          }}
        >
          <X />
        </Button>
      </div>
      {query.isError && run === undefined ? (
        <Notice tone="destructive">
          <p>{t("readFailed")}</p>
          <Button type="button" variant="outline" size="sm" className="mt-2 min-h-11 sm:min-h-8" onClick={() => void query.refetch()}>
            {t("retry")}
          </Button>
        </Notice>
      ) : run === undefined ? (
        <p className="text-sm text-muted-foreground" aria-busy="true">
          {t("reading")}
        </p>
      ) : (
        <>
          {query.isError ? (
            // The reads go on failing: what is shown is as old as the last answer, and is said to be.
            <Notice tone="warning">
              <p>{t("readStale", { time: readInstant(query.dataUpdatedAt, locale) })}</p>
            </Notice>
          ) : null}
          <Body
            {...props}
            run={run}
            startOver={startOver}
            onStartOver={() => {
              if (run) setAgain(`${run.id}:${run.attempt}`);
              focusHeading();
            }}
            onBack={() => {
              setAgain(null);
              focusHeading();
            }}
            focusHeading={focusHeading}
          />
        </>
      )}
    </section>
  );
}

function Body({
  yearId,
  writable,
  groupById,
  subjectById,
  onShowGroup,
  onOpenBrick,
  guard,
  onRestored,
  run,
  startOver,
  onStartOver,
  onBack,
  focusHeading,
}: FirstSchedulePanelProps & { run: FirstScheduleRun | null; startOver: boolean; onStartOver: () => void; onBack: () => void; focusHeading: () => void }) {
  const t = useTranslations("firstSchedule");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const queryClient = useQueryClient();
  const handWork = useHandWorkAsk();
  const [mayMove, setMayMove] = useState(false);
  // The tick is the form's that is on the screen: once the form is left, by Tillbaka, by a start or by a run begun elsewhere, the next one opens without it,
  // so that a run is never let move what stood by a box the person has not seen ticked.
  const formShown = run === null || run.undoneAt !== null || startOver;
  useEffect(() => {
    if (!formShown) setMayMove(false);
  }, [formShown]);
  const [confirming, setConfirming] = useState(false);

  const readAgain = () => queryClient.invalidateQueries({ queryKey: firstScheduleKey(yearId) });
  /** A button that was pressed is gone once the answer is in: the focus goes to the heading, and the run is read again. */
  const moved = () => {
    focusHeading();
    return readAgain();
  };
  /** A refusal is the gateway's sentence; a no to the question before a change in Direkt is an answer and not a failure. */
  const said = (error: unknown) => {
    if (error instanceof DirectReachDeclined) return;
    toast.error(apiErrorText(error as Error, tCommon));
    void readAgain();
  };

  const start = useMutation({
    mutationFn: () => guard(() => startFirstSchedule(yearId, mayMove), { change: "firstSchedule", academicYearId: yearId }),
    onSuccess: moved,
    onError: said,
  });
  const stop = useMutation({ mutationFn: (runId: string) => stopFirstSchedule(runId), onSuccess: moved, onError: said });
  const resume = useMutation({
    mutationFn: (runId: string) => guard(() => continueFirstSchedule(runId), { change: "firstSchedule", academicYearId: yearId }),
    onSuccess: moved,
    onError: said,
  });
  const undo = useMutation({
    // In Direkt the restore takes and moves published lessons: the school's question comes first here too, as for start and continue.
    mutationFn: async (runId: string) => {
      const put = (handChanged?: number) => guard(() => undoFirstSchedule(runId, handChanged), { change: "firstScheduleUndo", academicYearId: yearId });
      try {
        await put();
      } catch (error) {
        // In Direkt the restore would take published lessons somebody has worked on: the numbers are shown, and the count sent back (Versioner's question).
        const work = handWorkOf(error);
        if (work === null) throw error;
        if (!(await handWork.ask(work))) return false;
        await put(work.handChanged);
      }
      return true;
    },
    onSuccess: (done) => {
      if (!done) return void toast.error(t("undoNotDone"));
      toast.success(t("undone"));
      for (const key of BOARD_READS) void queryClient.invalidateQueries({ queryKey: [key] });
      onRestored();
      void moved();
    },
    onError: said,
  });
  // A row's brick is looked for when it is asked for, not when the run ended: somebody may have laid it since.
  const find = useMutation({
    mutationFn: async (row: LeftRow) => {
      const tray = await fetchTray(yearId);
      if (tray === null) throw new Error("the tray was not read");
      const mine = tray.bricks.filter((brick) => brick.studentGroupId === row.studentGroupId && brick.subjectId === row.subjectId);
      // Only a brick with no `cannotPlace` has a form of its own; a block's card the run could not lay is left for its block.
      const brick = mine.find((entry) => entry.cannotPlace === null);
      // Att lägga reads again before it shows: its own last read may be older than this one.
      if (brick !== undefined) await queryClient.invalidateQueries({ queryKey: ["boardTray"] });
      // "Redan lagd" only when no brick is left: one that is there and has no form of its own is a block's, or a share with no teacher.
      const why = mine.length === 0 ? "next.gone" : mine.some((entry) => entry.teacherId === null && entry.cannotPlace === "NO_TEACHER") ? "next.noTeacher" : "next.ofABlock";
      return { brick, why } as const;
    },
  });
  // The callbacks of the call and not of the mutation: a panel that has been closed, or a year that has been left, opens nothing and says nothing.
  const openBrick = (row: LeftRow) =>
    find.mutate(row, {
      onSuccess: ({ brick, why }) => {
        if (brick === undefined) return void toast.info(t(why, { group: row.group, subject: row.subject }));
        onOpenBrick({ key: brickKey(brick), groupId: row.studentGroupId });
      },
      onError: () => void toast.error(t("next.readFailed")),
    });
  const busy = start.isPending || stop.isPending || resume.isPending || undo.isPending;

  const spoken = run === null || run.undoneAt !== null ? "" : isActive(run) ? spokenPhase(t, run) : endedText(t, run);

  return (
    <div className="space-y-3">
      {/* Polite and without role="status": the page has a status line of its own. */}
      <p className="sr-only" aria-live="polite">
        {spoken}
      </p>

      {run === null || run.undoneAt !== null || startOver ? (
        <StartForm
          yearId={yearId}
          mayMove={mayMove}
          onMayMove={setMayMove}
          onStart={() => start.mutate()}
          busy={busy}
          writable={writable}
          onBack={startOver && run?.undoneAt === null ? onBack : undefined}
          before={
            run?.undoneAt ? (
              <p className="text-sm text-muted-foreground">{t("wasUndone", { time: runInstant(run.undoneAt, locale) })}</p>
            ) : startOver && run?.canUndo ? (
              // *Ångra allt* is the latest run's alone: said before the run that takes it away is started.
              <Notice tone="warning">
                <p>{t("newRunEndsUndo")}</p>
              </Notice>
            ) : null
          }
        />
      ) : isActive(run) ? (
        <Progress run={run} onStop={() => stop.mutate(run.id)} busy={busy} writable={writable} />
      ) : (
        <Summary
          run={run}
          groupById={groupById}
          subjectById={subjectById}
          onShowGroup={onShowGroup}
          onOpenBrick={openBrick}
          onPrepare={() => {
            setMayMove(true);
            onStartOver();
          }}
          writable={writable}
          busy={busy || find.isPending}
          onContinue={() => resume.mutate(run.id)}
          onStartOver={onStartOver}
          onUndo={() => setConfirming(true)}
        />
      )}

      {run ? (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={t("undoTitle")}
          description={[
            t("undoBody", { time: runInstant(run.createdAt, locale), placed: run.placed, moved: run.moved }),
            run.publishedSince === null ? null : t(run.publishedSince === "DIRECT" ? "undoPublishedDirect" : "undoPublishedDraft"),
          ]
            .filter(Boolean)
            .join(" ")}
          confirmLabel={t("undoConfirm")}
          onConfirm={() => {
            setConfirming(false);
            undo.mutate(run.id);
          }}
        />
      ) : null}
      <p className="max-w-prose text-xs text-muted-foreground">
        {t("help")} <HandbookSectionLink section={FIRST_SCHEDULE_SECTION} />
      </p>
      {handWork.question}
    </div>
  );
}

function StartForm({ yearId, mayMove, onMayMove, onStart, onBack, busy, writable, before }: { yearId: string; mayMove: boolean; onMayMove: (value: boolean) => void; onStart: () => void; onBack?: () => void; busy: boolean; writable: boolean; before: ReactNode }) {
  const t = useTranslations("firstSchedule");
  return (
    <div className="space-y-3">
      {before}
      <p className="max-w-prose text-sm">{t("intro")}</p>
      <p className="max-w-prose text-sm text-muted-foreground">{t("introUndo")}</p>
      <p className="max-w-prose text-sm text-muted-foreground">{t("duration")}</p>
      <p className="max-w-prose text-sm text-muted-foreground">{t("busyNote")}</p>
      <FirstScheduleBefore yearId={yearId} writable={writable} />
      {writable ? (
        <div data-writes="SCHEMALAGGNING" className="space-y-2">
          <label className="flex min-h-11 items-start gap-2 text-sm sm:min-h-0">
            <input type="checkbox" className="mt-1" checked={mayMove} onChange={(event) => onMayMove(event.target.checked)} aria-describedby="first-schedule-move-hint" />
            <span>{t("mayMove")}</span>
          </label>
          <p id="first-schedule-move-hint" className="max-w-prose text-xs text-muted-foreground">
            {t("mayMoveHint")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" className="min-h-11 sm:min-h-9" disabled={busy} onClick={onStart}>
              {t("start")}
            </Button>
            {onBack ? (
              <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" onClick={onBack}>
                {t("back")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

type Words = ReturnType<typeof useTranslations>;

const PHASES: Record<RunPhase, "phaseEngine" | "phaseRounds" | "phasePasses" | "phaseRoom" | "phaseAgain" | "phaseClassrooms"> = {
  ENGINE: "phaseEngine",
  ROUNDS: "phaseRounds",
  PASSES: "phasePasses",
  ROOM: "phaseRoom",
  AGAIN: "phaseAgain",
  CLASSROOMS: "phaseClassrooms",
};

/** Where a going run is, in one sentence. */
function phaseText(t: Words, run: FirstScheduleRun): string {
  // Only while the engine searches (and the fill's proposal is counted) is nothing being written. A first write that is open has not reached the row's counts, and finishes all the same.
  if (run.status === "STOPPING") return t(run.phase === "ENGINE" && run.round === 0 && run.placed === 0 && run.moved === 0 ? "stoppingNothing" : "stopping");
  if (run.status === "PENDING") return t("waiting");
  // A phase this page does not know (the API is newer than the open tab) says what no phase says, never a key of the catalogue.
  if (run.phase === null || !(run.phase in PHASES)) return t("starting");
  return t(PHASES[run.phase], { round: run.round, rounds: run.rounds, grade: run.roundGrade === null ? "none" : String(run.roundGrade), pass: run.pass });
}

/** What a screen reader is told of a going run: the phase, without the round that would be said every few seconds. */
function spokenPhase(t: Words, run: FirstScheduleRun): string {
  if (run.status !== "RUNNING" || run.phase === null || !(run.phase in PHASES)) return phaseText(t, run);
  return t(`spoken.${run.phase}`);
}

/** How an ended run ended, in one sentence. */
function endedText(t: Words, run: FirstScheduleRun): string {
  if (run.status === "STOPPED") return t("endedStopped");
  if (run.status === "FAILED") return t("endedFailed");
  const left = run.total - run.laid;
  return left > 0 ? t("endedLeft", { count: left }) : t("endedAll");
}

function Progress({ run, onStop, busy, writable }: { run: FirstScheduleRun; onStop: () => void; busy: boolean; writable: boolean }) {
  const t = useTranslations("firstSchedule");
  const locale = useLocale();
  const time = runInstant(run.createdAt, locale);
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium" data-testid="first-schedule-phase">
        {phaseText(t, run)}
      </p>
      {run.total > 0 ? (
        <>
          <div role="progressbar" aria-label={t("progressLabel")} aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.laid} className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${Math.round((Math.min(run.laid, run.total) / run.total) * 100)}%` }} />
          </div>
          <p className="text-sm tabular-nums">{t("laidOf", { laid: run.laid, total: run.total })}</p>
        </>
      ) : null}
      <p className="text-xs text-muted-foreground">{run.startedBy ? t("startedBy", { time, name: run.startedBy }) : t("startedAt", { time })}</p>
      <p className="max-w-prose text-xs text-muted-foreground">
        {t("leaveNote")} {t("busyNote")}
      </p>
      {writable ? (
        <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy || run.status === "STOPPING"} onClick={onStop} data-writes="SCHEMALAGGNING">
          {t("stop")}
        </Button>
      ) : null}
    </div>
  );
}

function Summary({
  run,
  groupById,
  subjectById,
  onShowGroup,
  onOpenBrick,
  onPrepare,
  writable,
  busy,
  onContinue,
  onStartOver,
  onUndo,
}: {
  run: FirstScheduleRun;
  groupById: ReadonlyMap<string, { name: string }>;
  subjectById: ReadonlyMap<string, { name: string }>;
  onShowGroup: (groupId: string) => void;
  onOpenBrick: (row: LeftRow) => void;
  onPrepare: () => void;
  writable: boolean;
  busy: boolean;
  onContinue: () => void;
  onStartOver: () => void;
  onUndo: () => void;
}) {
  const t = useTranslations("firstSchedule");
  // The rules' names are the fill dialog's own: the same rules, shutting the same times.
  const tFill = useTranslations("fillDialog");
  const locale = useLocale();
  const rows = leftRows(run.leftover ?? [], (id) => groupById.get(id)?.name, (id) => subjectById.get(id)?.name);
  const broken = (BROKEN as readonly string[]).includes(run.errorCode ?? "") ? (run.errorCode as (typeof BROKEN)[number]) : null;
  const undoBlocked = whyNoUndo(t, run, locale);
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium" data-testid="first-schedule-ended">
        {endedText(t, run)}
      </p>
      {run.status === "FAILED" ? (
        // A code the panel has no sentence for is never shown: it says nothing to the reader.
        <Notice tone="warning">{broken ? t(`failed.${broken}`) : t("failed.OTHER")}</Notice>
      ) : null}
      {run.total > 0 ? <p className="text-sm tabular-nums">{t("result", { laid: run.laid, total: run.total, placed: run.placed, moved: run.moved })}</p> : null}

      {rows.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">{t("leftTitle")}</h3>
          <p className="text-xs text-muted-foreground">{t("leftHint")}</p>
          <ul className="divide-y rounded-md border">
            {rows.map((row) => (
              <li key={`${row.studentGroupId}|${row.subjectId}|${row.reason}`} className="flex flex-wrap items-center justify-between gap-2 p-2">
                <p className="min-w-0 flex-1 basis-48 text-sm">
                  <span className="font-medium">{t("leftRow", { group: row.group, subject: row.subject, count: row.count })}</span>
                  <span className="block text-muted-foreground">{t(`reasons.${row.reason}`, { count: row.count })}</span>
                  {stoppingRulesOf(row).length > 0 ? <span className="block text-xs text-muted-foreground">{tFill("stoppedBy", { rules: stoppingRulesOf(row).map((rule) => tFill(`stoppingRules.${rule}`)).join(", ") })}</span> : null}
                </p>
                <Button type="button" variant="link" size="sm" className="h-auto min-h-11 max-w-full whitespace-normal p-0 text-left sm:min-h-8" onClick={() => onShowGroup(row.studentGroupId)}>
                  {t("showGroup", { group: row.group })}
                </Button>
                <div className="basis-full">
                  <LeftNext row={row} writable={writable} busy={busy} canContinue={run.canContinue} onOpenBrick={onOpenBrick} onPrepare={onPrepare} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {writable ? (
        <div className="flex flex-wrap items-center gap-2" data-writes="SCHEMALAGGNING">
          {run.canContinue ? (
            <Button type="button" className="min-h-11 sm:min-h-9" disabled={busy} onClick={onContinue}>
              {t("continue")}
            </Button>
          ) : null}
          <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy} onClick={onStartOver}>
            {t("startNew")}
          </Button>
          {run.canUndo ? (
            <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy} onClick={onUndo}>
              {t("undo")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {undoBlocked ? (
        <p className="max-w-prose text-xs text-muted-foreground" data-testid="first-schedule-no-undo">
          {undoBlocked}
        </p>
      ) : null}
    </div>
  );
}

/** Why *Ångra allt* is not offered for an ended run that has not been undone; null when it is. */
function whyNoUndo(t: Words, run: FirstScheduleRun, locale: string): string | null {
  if (run.canUndo || run.undoneAt !== null) return null;
  if (run.changed) {
    const { at, by } = run.changed;
    if (at === null) return t("noUndoChangedWhile");
    return by === null ? t("noUndoChangedUnnamed", { time: runInstant(at, locale) }) : t("noUndoChanged", { time: runInstant(at, locale), name: by });
  }
  if (run.versionId === null) {
    // A stopped or broken-off run that cannot be continued either has had its version removed: the button that is not there is said too.
    if (!run.canContinue && (run.status === "STOPPED" || run.status === "FAILED")) return t("noUndoNoVersionContinue");
    return run.placed === 0 && run.moved === 0 ? t("noUndoNothing") : t("noUndoNoVersion");
  }
  return t("noUndoOther");
}
