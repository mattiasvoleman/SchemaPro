"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Notice } from "@/components/ui/notice";
import { Link } from "@/i18n/navigation";
import { periodDay } from "@/lib/period-note";
import { problemSentence } from "@/lib/problem-sentences";
import { isActive, leftReason, startedInstant } from "@/lib/teacher-handover";
import type { HandoverRunData } from "@/lib/teacher-handover-types";

/*
 * The year's latest handover: its progress while it goes, and afterwards what it wrote, what stayed and why, with Fortsätt and Ångra allt. Everybody who may see it sees the
 * same, whoever started it; the buttons are only for who may write (the gateway refuses the others).
 */

export interface HandoverRunPanelProps {
  run: HandoverRunData;
  writable: boolean;
  busy: boolean;
  onStop: (runId: string) => void;
  onContinue: (runId: string) => void;
  onUndo: (runId: string) => void;
}

/** Where each kind the handover does not move is changed by hand. */
const BY_HAND = [
  ["duties", "/admin/staffing"],
  ["shifts", "/admin/supervision"],
  ["classes", "/admin/class-teachers"],
  ["exams", "/admin/activities/exams"],
] as const;

export function HandoverRunPanel({ run, writable, busy, onStop, onContinue, onUndo }: HandoverRunPanelProps) {
  const t = useTranslations("teacherHandover");
  const tCommon = useTranslations("common");
  const tDays = useTranslations("days");
  const locale = useLocale();
  const [confirming, setConfirming] = useState(false);
  const active = isActive(run);
  const undone = run.status === "UNDONE";
  const name = (teacher: HandoverRunData["fromTeacher"]) => teacher?.name ?? t("run.unnamed");
  const phase = t(`run.phase.${run.status}`);
  const error = run.errorCode ? (problemSentence(run.errorCode, run.errorParams, tCommon) ?? run.error) : null;
  const wrote = run.written.posts + run.written.lessons + run.written.rows > 0;
  const byHand = BY_HAND.filter(([kind]) => run.staying[kind] > 0);
  // The gateway says which list it sends: what stays with the leaving teacher, or, once Ångra allt has begun, what could not be put back, which is NOT with them.
  const undo = run.leftList === "UNDO";
  const named = (row: HandoverRunData["left"][number]) => {
    if (!row.subjectName || !row.groupName) return null;
    const what = { subject: row.subjectName, group: row.groupName };
    if (row.date) return t("run.leftDated", { ...what, date: periodDay(row.date, locale) });
    // Two lessons of one post are told apart by when they are.
    if (row.dayOfWeek && row.startTime) return t("run.leftLesson", { ...what, day: tDays(String(row.dayOfWeek)), start: row.startTime });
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
        </Notice>
      ) : null}
      {!active && !undone && wrote ? <p className="text-sm">{t("run.written", { ...run.written })}</p> : null}
      {undone ? <p className="text-sm">{t("run.undone")}</p> : null}
      {!active && !undone && run.mode === "DRAFT" && run.publishedSince === null && run.written.lessons > 0 ? (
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

      {writable && !active && run.undoRefused ? <p className="max-w-prose text-sm">{problemSentence(run.undoRefused.code, run.undoRefused.params, tCommon) ?? run.undoRefused.message}</p> : null}

      {writable ? (
        <div className="flex flex-wrap items-center gap-2" data-writes="PLANERING SCHEMALAGGNING">
          {active && !run.undoing ? (
            <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy || run.status === "STOPPING"} onClick={() => onStop(run.id)}>
              {t("run.stop")}
            </Button>
          ) : null}
          {run.canContinue ? (
            <Button type="button" className="min-h-11 sm:min-h-9" disabled={busy} onClick={() => onContinue(run.id)}>
              {t("run.continue")}
            </Button>
          ) : null}
          {run.canUndo ? (
            <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy} onClick={() => setConfirming(true)}>
              {t("run.undo")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("run.undoTitle")}
        description={t("run.undoBody")}
        confirmLabel={t("run.undoConfirm")}
        onConfirm={() => {
          setConfirming(false);
          onUndo(run.id);
        }}
      />
    </div>
  );
}
