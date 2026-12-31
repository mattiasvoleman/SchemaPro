"use client";

import { useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Notice } from "@/components/ui/notice";
import { Link } from "@/i18n/navigation";
import { engineMessage } from "@/lib/engine-message";
import { periodDay } from "@/lib/period-note";
import { problemSentence } from "@/lib/problem-sentences";
import { isActive, leftReason, REST_KINDS, startedInstant, weekdayInSentence } from "@/lib/teacher-handover";
import { useProblemCodes } from "@/lib/use-problem-codes";
import type { HandoverEarlierRun, HandoverRunData } from "@/lib/teacher-handover-types";

/*
 * The handover that goes, or was worked on last: its progress while it goes, and afterwards what it wrote, what stayed and why, with Fortsätt and Ångra allt. Under it, the
 * year's earlier ones that something can still be done about. Everybody who may see them sees the same, whoever started them; the buttons are only for who may write (the
 * gateway refuses the others).
 */

export interface HandoverRunPanelProps {
  run: HandoverRunData;
  writable: boolean;
  busy: boolean;
  onStop: (runId: string) => void;
  onContinue: (runId: string) => void;
  onUndo: (runId: string) => void;
  /** Focus goes to the run's heading: the question about it has closed, and what was pressed is gone or greyed. */
  onAsked: () => void;
}

/** Where each kind the handover does not move is changed by hand. */
const BY_HAND = [
  ["duties", "/admin/staffing"],
  ["shifts", "/admin/supervision"],
  ["classes", "/admin/class-teachers"],
  ["exams", "/admin/activities/exams"],
] as const;

export function HandoverRunPanel({ run, writable, busy, onStop, onContinue, onUndo, onAsked }: HandoverRunPanelProps) {
  useProblemCodes();
  const t = useTranslations("teacherHandover");
  const tCommon = useTranslations("common");
  const tEngine = useTranslations("engineMessages");
  const tDays = useTranslations("days");
  const locale = useLocale();
  const active = isActive(run);
  const undone = run.status === "UNDONE";
  const name = (teacher: HandoverRunData["fromTeacher"]) => teacher?.name ?? t("run.unnamed");
  const undoHalted = run.undoing && !active && !undone;
  const phase = t(`run.phase.${phaseOf(run)}`);
  // A step refused for a tjänst or a behörighet carries a code of the engine's catalogue; where it stopped is in the params. A step can be refused by any of the gateway's codes
  // and the row keeps few of their values: a sentence that cannot be filled is the run's general one, never the row's English.
  const general = run.errorCode ? (problemSentence("TEACHER_HANDOVER_FAILED", null, tCommon) ?? run.error) : null;
  const error = !run.errorCode
    ? null
    : run.errorCode.startsWith("STAFF_")
      ? engineMessage(tEngine, { code: run.errorCode, message: general ?? run.errorCode, params: run.errorParams ?? {} })
      : (problemSentence(run.errorCode, run.errorParams, tCommon) ?? general);
  const { atGroup, atSubject } = run.errorParams ?? {};
  const teaching = run.written.posts + run.written.lessons + run.written.rows > 0;
  const rest = REST_KINDS.filter((kind) => (run.written[kind] ?? 0) > 0);
  const wrote = teaching || rest.length > 0;
  const byHand = BY_HAND.filter(([kind]) => run.staying[kind] > 0);
  // The gateway says which list it sends: what stays with the leaving teacher, or, once Ångra allt has begun, what could not be put back, which is NOT with them.
  const undo = run.leftList === "UNDO";
  const named = (row: HandoverRunData["left"][number]) => {
    if (row.thing) {
      if (!row.label) return null;
      if (row.thing === "SHIFT" && row.dayOfWeek && row.startTime) return t("run.leftThing.SHIFT", { name: row.label, day: weekdayInSentence(tDays(String(row.dayOfWeek)), locale), start: row.startTime });
      return t(`run.leftThing.${row.thing}`, { name: row.label, day: "", start: "" });
    }
    if (!row.subjectName || !row.groupName) return null;
    const what = { subject: row.subjectName, group: row.groupName };
    if (row.date) return t("run.leftDated", { ...what, date: periodDay(row.date, locale) });
    // Two lessons of one post are told apart by when they are.
    if (row.dayOfWeek && row.startTime) return t("run.leftLesson", { ...what, day: weekdayInSentence(tDays(String(row.dayOfWeek)), locale), start: row.startTime });
    return t("run.leftPost", what);
  };

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium [overflow-wrap:anywhere]">{t("run.title", { from: name(run.fromTeacher), to: name(run.toTeacher), date: periodDay(run.fromDate, locale) })}</p>
      {/* Polite and without role="status": the page has a status line of its own. */}
      <p className="text-sm" data-testid="handover-phase" aria-live="polite">
        {phase}
      </p>
      {active && run.total > 0 ? (
        <>
          <div role="progressbar" aria-label={t("run.progress")} aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.done} className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${Math.round((Math.min(run.done, run.total) / run.total) * 100)}%` }} />
          </div>
          <p className="text-sm tabular-nums">{t("run.doneOf", { done: run.done, total: run.total })}</p>
        </>
      ) : null}
      <p className="text-xs text-muted-foreground">{t("run.startedAt", { time: startedInstant(run.createdAt, locale) })}</p>
      {active ? <p className="max-w-prose text-xs text-muted-foreground">{t("run.leave")}</p> : null}

      {error ? (
        <Notice tone="destructive" role={null}>
          <p>{error}</p>
          {atGroup && atSubject ? <p>{t("run.stoppedAt", { group: String(atGroup), subject: String(atSubject) })}</p> : null}
        </Notice>
      ) : null}
      {!active && !undone && !undoHalted && wrote ? (
        <p className="text-sm">
          {teaching ? t("run.written", { posts: run.written.posts, lessons: run.written.lessons, rows: run.written.rows }) : null}
          {rest.length > 0
            ? `${teaching ? " " : ""}${t("run.writtenRest", { list: new Intl.ListFormat(locale === "en" ? "en-GB" : "sv-SE").format(rest.map((kind) => t(`run.staying.${kind}`, { count: run.written[kind] }))) })}`
            : ""}
        </p>
      ) : null}
      {!active && !undone && (run.classesToLeave ?? []).length > 0 ? (
        <Notice tone="warning" role={null}>
          <p>
            {t("run.classesToLeave", { name: name(run.fromTeacher), classes: new Intl.ListFormat(locale === "en" ? "en-GB" : "sv-SE").format(run.classesToLeave), date: periodDay(run.fromDate, locale) })}{" "}
            <Link href="/admin/class-teachers" className="underline underline-offset-2">
              {t("preview.goClasses")}
            </Link>
          </p>
        </Notice>
      ) : null}
      {undone ? <p className="text-sm">{t("run.undone")}</p> : null}
      {!active && !undone && run.openCount > 0 ? (
        <Notice tone="warning" role={null}>
          <p>{t("run.open", { count: run.openCount })}</p>
        </Notice>
      ) : null}
      {run.calendarBehind ? (
        <Notice tone="warning" role={null}>
          <p>{t("run.calendarBehind")}</p>
        </Notice>
      ) : null}
      {!active && !undone && run.mode === "DRAFT" && run.publishedSince === null && (run.written.lessons > 0 || run.awaitsPublication) ? (
        <Notice role={null}>
          <p>{t("run.publish")}</p>
        </Notice>
      ) : null}

      {!active && run.leftCount > 0 ? (
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">{t(undo ? "run.notBack" : "run.left")}</h3>
          <p className="text-sm">{t(undo ? "run.notBackCount" : "run.leftCount", { count: run.leftCount })}</p>
          <ul className="list-disc space-y-0.5 pl-5 text-sm">
            {run.left.map((row, index) => {
              const what = named(row);
              const why = t(`reason.${leftReason(row.reason)}`);
              return (
                <li key={index}>
                  {what ? `${what}: ${why}` : why}
                  {row.generateRefused ? <span className="block text-muted-foreground">{t("run.generateRefused")}</span> : null}
                </li>
              );
            })}
          </ul>
          {run.leftCount > run.left.length ? <p className="text-sm text-muted-foreground">{t("run.leftMore", { count: run.leftCount - run.left.length })}</p> : null}
        </div>
      ) : null}
      {!active && !undone && byHand.length > 0 ? (
        <p className="text-sm">
          {t("run.stayingNote")}{" "}
          {byHand.map(([kind, href], index) => (
            <span key={kind}>
              {index > 0 ? ", " : ""}
              <Link href={href} className="underline underline-offset-2">
                {t(`run.staying.${kind}`, { count: run.staying[kind] })}
              </Link>
            </span>
          ))}
          .
        </p>
      ) : null}

      {writable ? <HandoverUndoTerms run={run} /> : null}
      {writable ? <HandoverActions run={run} busy={busy} onStop={onStop} onContinue={onContinue} onUndo={onUndo} onAsked={onAsked} /> : null}
    </div>
  );
}

/** The word for where a run is. An undo that stopped or fell is not a handover that did: Fortsätt goes on undoing, and says so. */
function phaseOf(run: Pick<HandoverRunData, "status" | "undoing">) {
  return run.undoing && !isActive(run) && run.status !== "UNDONE" ? "UNDO_HALTED" : run.status;
}

/** Why Ångra allt is not offered, or until when it is. */
function HandoverUndoTerms({ run }: { run: Pick<HandoverRunData, "status" | "canUndo" | "undoRefused" | "undoUntil"> }) {
  useProblemCodes();
  const t = useTranslations("teacherHandover");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  if (isActive(run)) return null;
  if (run.undoRefused) return <p className="max-w-prose text-sm">{problemSentence(run.undoRefused.code, run.undoRefused.params, tCommon) ?? run.undoRefused.message}</p>;
  if (run.canUndo && run.undoUntil) return <p className="text-xs text-muted-foreground">{t("run.undoUntil", { time: startedInstant(run.undoUntil, locale) })}</p>;
  return null;
}

interface HandoverActionsProps {
  run: Pick<HandoverRunData, "id" | "status" | "undoing" | "canContinue" | "canUndo">;
  busy: boolean;
  onStop?: (runId: string) => void;
  onContinue: (runId: string) => void;
  onUndo: (runId: string) => void;
  onAsked: () => void;
  /** The element that says which run the buttons are of, when the page lists several. */
  describedBy?: string;
}

/** Stoppa, Fortsätt and Ångra allt of one run, with the question before the last. */
function HandoverActions({ run, busy, onStop, onContinue, onUndo, onAsked, describedBy }: HandoverActionsProps) {
  const t = useTranslations("teacherHandover");
  const [confirming, setConfirming] = useState(false);
  const answered = useRef(false);
  const active = isActive(run);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2" data-writes="PLANERING SCHEMALAGGNING">
        {onStop && active && !run.undoing ? (
          <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" aria-describedby={describedBy} disabled={busy || run.status === "STOPPING"} onClick={() => onStop(run.id)}>
            {t("run.stop")}
          </Button>
        ) : null}
        {run.canContinue ? (
          <Button type="button" className="min-h-11 sm:min-h-9" aria-describedby={describedBy} disabled={busy} onClick={() => onContinue(run.id)}>
            {t(run.undoing ? "run.continueUndo" : "run.continue")}
          </Button>
        ) : null}
        {/* A halted undo is gone on with by one button: Fortsätt where the run can be continued, and else this one. */}
        {run.canUndo && !(run.undoing && run.canContinue) ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-11 sm:min-h-9"
            aria-describedby={describedBy}
            disabled={busy}
            onClick={() => {
              answered.current = false;
              setConfirming(true);
            }}
          >
            {t(run.undoing ? "run.continueUndo" : "run.undo")}
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("run.undoTitle")}
        description={t("run.undoBody")}
        confirmLabel={t("run.undoConfirm")}
        onConfirm={() => {
          answered.current = true;
          setConfirming(false);
          onUndo(run.id);
        }}
        onCloseAutoFocus={(event) => {
          if (!answered.current) return;
          event.preventDefault();
          onAsked();
        }}
      />
    </>
  );
}

export interface HandoverEarlierListProps {
  runs: HandoverEarlierRun[];
  more: boolean;
  writable: boolean;
  busy: boolean;
  /** A run is going: nothing else of the year can be continued or undone meanwhile. */
  running: boolean;
  onContinue: (runId: string) => void;
  onUndo: (runId: string) => void;
  onAsked: () => void;
}

/** The year's earlier handovers that can still be continued or undone, or that say why they cannot. */
export function HandoverEarlierList({ runs, more, writable, busy, running, onContinue, onUndo, onAsked }: HandoverEarlierListProps) {
  const t = useTranslations("teacherHandover");
  const locale = useLocale();
  const id = useId();
  const name = (teacher: HandoverEarlierRun["fromTeacher"]) => teacher?.name ?? t("run.unnamed");
  return (
    <div className="space-y-2">
      {writable && running ? <p className="text-sm text-muted-foreground">{t("earlier.waiting")}</p> : null}
      <ul className="divide-y">
        {runs.map((run) => (
          <li key={run.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
            <div className="space-y-0.5">
              <p id={`${id}-${run.id}`} className="text-sm font-medium [overflow-wrap:anywhere]">
                {t("run.title", { from: name(run.fromTeacher), to: name(run.toTeacher), date: periodDay(run.fromDate, locale) })}
              </p>
              <p className="text-sm">{t(`run.phase.${phaseOf(run)}`)}</p>
              <p className="text-xs text-muted-foreground">{t("run.startedAt", { time: startedInstant(run.createdAt, locale) })}</p>
            </div>
            {writable && !running ? (
              <>
                <HandoverUndoTerms run={run} />
                <HandoverActions run={run} busy={busy} onContinue={onContinue} onUndo={onUndo} onAsked={onAsked} describedBy={`${id}-${run.id}`} />
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {more ? <p className="text-sm text-muted-foreground">{t("earlier.more", { count: runs.length })}</p> : null}
    </div>
  );
}
