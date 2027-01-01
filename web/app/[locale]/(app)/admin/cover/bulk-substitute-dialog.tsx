"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, OctagonX, TriangleAlert, UserPlus } from "lucide-react";
import { engineMessage, type MessageLookup } from "@/lib/engine-message";
import { useCoverBoard, useSubstituteApply, useSubstitutePreview } from "@/lib/cover-queries";
import type { BoardItem, SubstitutePreview, SubstitutePreviewInput, SubstituteRow } from "@/lib/cover-types";
import { coverErrorText, errorCode, errorParams, pairKey, weekOf } from "@/lib/cover-view";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/ui/load-error";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface BulkSubstituteDialogProps {
  /** The ticked pairs of the board, those with a decision included; null when closed. */
  rows: BoardItem[] | null;
  /** The board's date: the week whose rastvaktspass are counted. */
  date: string;
  nameOf: (userId: string) => string;
  /** "måndag 4 januari 08:00–09:00 · Matematik · 7A" for a lesson on the board. */
  describe: (item: BoardItem) => string;
  /** Warnings and refusals in words (the board's own lookup). */
  lookup: MessageLookup;
  onOpenChange: (open: boolean) => void;
  /** The write went through. */
  onDone: () => void;
  /** Close and show the week's rastvaktspass. */
  onShowPasses: () => void;
}

/** What the row says to put before the refusal or the warnings: what it has today. */
function useCurrentText(nameOf: (userId: string) => string) {
  const t = useTranslations("coverBulkSubstitute");
  return (row: SubstituteRow): string[] => {
    const current = row.current;
    if (!current) return [];
    const lines: string[] = [];
    const name = current.substituteId ? nameOf(current.substituteId) : null;
    if (current.status === "COVERED") lines.push(name ? t("current.covered", { name }) : t("current.coveredSomeone"));
    else if (current.status === "CANCELLED") lines.push(t("current.cancelled"));
    else if (current.status === "HANDLED") lines.push(t(current.decision === "CO_TEACHER" ? "current.coTeacher" : "current.supervised"));
    else if (current.stale) lines.push(name ? t("current.stale", { name }) : t("current.staleDecision"));
    if (current.asked > 0) lines.push(t("current.asked", { count: current.asked }));
    return lines;
  };
}

/**
 * The substitute takes lessons, not rastvaktspass: how many of the absent teachers' passes are open this week, with the way to them. Rendered with
 * the dialog's content, so the week is read only while it is open (the board's own read, when a week is shown).
 */
function OpenPasses({ date, absent, onShowPasses }: { date: string; absent: ReadonlySet<string>; onShowPasses: () => void }) {
  const t = useTranslations("coverBulkSubstitute");
  const week = weekOf(date);
  const board = useCoverBoard(week.from, week.to);
  const count = (board.data?.supervision ?? []).filter(
    (pass) => pass.status === "OPEN" && !pass.passed && pass.runs !== false && pass.absenceActive !== false && absent.has(pass.absentTeacherId),
  ).length;
  if (count === 0) return null;
  return (
    <Notice>
      <span>{t("passes", { count })}</span>{" "}
      <button type="button" className="font-medium underline underline-offset-2" onClick={onShowPasses}>
        {t("showPasses")}
      </button>
    </Notice>
  );
}

/**
 * "Vikarie till markerade": one substitute for the ticked pairs. The gateway
 * says who can take how many of them, and once one is chosen what each row
 * would say, counted with the ones ticked before it; nothing is written until
 * "Tillsätt", and then all the ticked rows or none. A row with a warning, or
 * with a decision or an open question already, is not ticked to begin with; a
 * ticked row that gets a warning the person did not tick on is unticked by the
 * gateway, and the status line says so.
 */
export function BulkSubstituteDialog({ rows, date, nameOf, describe, lookup, onOpenChange, onDone, onShowPasses }: BulkSubstituteDialogProps) {
  const t = useTranslations("coverBulkSubstitute");
  const tErrors = useTranslations("coverErrors") as unknown as MessageLookup;
  const tCommon = useTranslations("common");
  const currentText = useCurrentText(nameOf);
  const apply = useSubstituteApply();
  const [chosen, setChosen] = useState<string | null>(null);
  /** The ticks as the person set them; null until they touch one, and the gateway's own stand. */
  const [ticks, setTicks] = useState<Record<string, boolean> | null>(null);
  /** The warning codes each row carried when the person ticked it: what they ticked through. */
  const [seen, setSeen] = useState<Record<string, string[]>>({});
  /** The last answer for the chosen person, which stays on screen, ticks and all, when a later one is refused. */
  const [kept, setKept] = useState<{ substituteId: string; answer: SubstitutePreview } | null>(null);

  const open = rows !== null;
  useEffect(() => {
    if (!open) {
      setChosen(null);
      setTicks(null);
      setSeen({});
      setKept(null);
    }
  }, [open]);

  const pairs = (rows ?? []).map((row) => ({ lessonId: row.lessonId, absenceId: row.absenceId }));
  const rankingInput: SubstitutePreviewInput | null = open && chosen === null ? { items: pairs } : null;
  const rowsInput: SubstitutePreviewInput | null =
    open && chosen !== null
      ? {
          substituteId: chosen,
          items: pairs.map((pair) => {
            const key = pairKey(pair);
            const tick = ticks?.[key];
            if (tick === undefined) return pair;
            const codes = tick ? seen[key] : undefined;
            return { ...pair, take: tick, ...(codes?.length ? { approved: codes } : {}) };
          }),
        }
      : null;
  const ranking = useSubstitutePreview(rankingInput);
  const judged = useSubstitutePreview(rowsInput);

  const byKey = new Map((rows ?? []).map((row) => [pairKey(row), row]));
  if (chosen !== null && judged.data && !judged.isPlaceholderData && kept?.answer !== judged.data) {
    setKept({ substituteId: chosen, answer: judged.data });
  }
  const shown = (judged.data ?? (kept?.substituteId === chosen ? kept?.answer : undefined))?.rows ?? null;
  const counting = judged.isFetching;
  // The rows on screen are the answer to what was asked last, and not an earlier one held while it is counted or after it was refused.
  const answered = !judged.isPlaceholderData && !judged.isError;
  /** The row of the same lesson a follower goes with. */
  const leaderOf = (row: SubstituteRow) => (row.follows === null ? undefined : (shown ?? []).find((other) => other.lessonId === row.lessonId && other.absenceId === row.follows));
  // A box as it stands: a follower's is its leader's; else the answer's, or the press while that is counted or refused. The count and the button say the same.
  const boxed = (row: SubstituteRow): boolean => {
    const leader = leaderOf(row);
    if (leader) return boxed(leader);
    return answered ? row.take : (ticks?.[pairKey(row)] ?? row.take);
  };
  const taken = (shown ?? []).filter(boxed);
  // The gateway counts the rows it wrote; a follower is covered by its leader's and is counted here, as the button counted it.
  const followers = taken.filter((row) => row.follows !== null).length;
  const dropped = answered && !counting ? (shown ?? []).filter((row) => !row.take && row.warnings.length > 0 && ticks?.[pairKey(row)] === true).length : 0;

  const toggle = (key: string, on: boolean) => {
    // The boxes as the answer has them (a row it unticked stays so), and what was pressed since.
    const boxes = Object.fromEntries((shown ?? []).map((row) => [pairKey(row), row.take]));
    const row = (shown ?? []).find((candidate) => pairKey(candidate) === key);
    if (on && row) setSeen((before) => ({ ...before, [key]: row.warnings.map((warning) => warning.code) }));
    setTicks({ ...(answered ? boxes : { ...boxes, ...ticks }), [key]: on });
  };

  const choose = (userId: string) => {
    setTicks(null);
    setSeen({});
    setKept(null);
    setChosen(userId);
  };

  const submit = async () => {
    if (!chosen || !judged.data?.rows || judged.isError || taken.length === 0 || counting) return;
    try {
      const result = await apply.mutateAsync({
        substituteId: chosen,
        basis: judged.data.basis,
        items: judged.data.rows.map((row) => ({
          lessonId: row.lessonId,
          absenceId: row.absenceId,
          take: row.take,
          fingerprint: row.fingerprint,
        })),
      });
      toast.success(
        result.alreadyApplied
          ? t("alreadyApplied", { count: result.alreadyApplied + followers })
          : t("applied", { count: result.applied + followers, name: nameOf(chosen) }),
      );
      onDone();
      onOpenChange(false);
    } catch (error) {
      const code = errorCode(error);
      const lessonId = errorParams(error).lessonId;
      const row = typeof lessonId === "string" ? (rows ?? []).find((item) => item.lessonId === lessonId) : undefined;
      const said =
        code === "TRANSACTION_TIMED_OUT"
          ? t("timedOut")
          : code === "COVER_PROPOSAL_STALE"
            ? t("stale")
            : coverErrorText(tErrors, error, tCommon);
      toast.error(row ? `${describe(row)}: ${said}` : said);
      // Counted again with the same ticks; a new warning is then shown on its row.
      if (code === "COVER_PROPOSAL_STALE" || code === "COVER_NEW_WARNING" || code === "COVER_STALE") void judged.refetch();
    }
  };

  /** The gateway's own sentence for a refused preview, and the same question again. */
  const refused = (error: unknown, again: () => void) => (
    <LoadError
      variant="inline"
      title={t("loadFailed")}
      hint={coverErrorText(tErrors, error, tCommon)}
      action={
        <Button type="button" variant="outline" size="sm" onClick={again}>
          {tCommon("retry")}
        </Button>
      }
    />
  );

  const renderRanking = () => {
    if (ranking.isError) return refused(ranking.error, () => void ranking.refetch());
    if (!ranking.data) {
      return (
        <div aria-busy="true">
          <Skeleton className="h-40 w-full" />
        </div>
      );
    }
    const candidates = ranking.data.candidates ?? [];
    return (
      <div className="space-y-2">
        {candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <ul className="max-h-[50vh] space-y-2 overflow-y-auto" aria-label={t("listLabel")}>
            {candidates.map((candidate) => (
              <li key={candidate.userId}>
                <button
                  type="button"
                  onClick={() => choose(candidate.userId)}
                  className="flex w-full flex-wrap items-center gap-2 rounded-md border p-3 text-left text-sm transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <span className="font-medium">{nameOf(candidate.userId)}</span>
                  {candidate.kind === "POOL" ? <Badge variant="secondary">{t("pool")}</Badge> : null}
                  <span className="ml-auto tabular-nums">{t("canTake", { count: candidate.rows, total: pairs.length })}</span>
                  <span className="w-full text-xs text-muted-foreground">
                    {t("counter", { week: candidate.counter.weekLessons, term: candidate.counter.termLessons })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {ranking.data.outOfReach > 0 ? (
          <p className="text-xs text-muted-foreground">{t("outOfReach", { count: ranking.data.outOfReach })}</p>
        ) : null}
      </div>
    );
  };

  const renderRows = () => {
    if (!shown) {
      return (
        <div aria-busy="true">
          <Skeleton className="h-40 w-full" />
        </div>
      );
    }
    return (
      <ul className="max-h-[50vh] divide-y overflow-y-auto rounded-md border" aria-label={t("rowsLabel")}>
        {shown.map((row) => {
          const key = pairKey(row);
          const item = byKey.get(key);
          if (!item) return null;
          const lesson = describe(item);
          const blocked = row.verdict === "REFUSED" || row.verdict === "DECIDED" || row.verdict === "FOLLOWS";
          const leader = row.follows === null ? undefined : byKey.get(pairKey({ lessonId: row.lessonId, absenceId: row.follows }));
          const hint = `bulk-substitute-${key.replace(":", "-")}`;
          return (
            <li key={key} className="flex items-start gap-3 px-3 py-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                aria-label={t("take", { lesson, absent: nameOf(item.absentTeacherId) })}
                aria-describedby={hint}
                // The box follows the press at once; the answer to the press decides when it comes.
                checked={boxed(row)}
                disabled={blocked || apply.isPending}
                onChange={(event) => toggle(key, event.target.checked)}
              />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{lesson}</p>
                <p className="text-muted-foreground">{t("absent", { name: nameOf(item.absentTeacherId) })}</p>
                <div id={hint}>
                  {currentText(row).map((line) => (
                    <p key={line} className="text-muted-foreground">
                      {line}
                    </p>
                  ))}
                  {/* An icon and a word, never a colour alone; the words stay in the foreground (Notice's rule). */}
                  {leader ? (
                    <p className="text-muted-foreground">
                      {t(leaderOf(row)?.verdict === "REFUSED" ? "followsRefused" : "follows", { name: nameOf(leader.absentTeacherId) })}
                    </p>
                  ) : null}
                  {row.warnings.map((warning, index) => (
                    <p key={`${warning.code}-${index}`} className="flex items-start gap-1.5">
                      <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning-strong" />
                      <span>
                        <span className="font-medium">{t("warning")}</span>{" "}
                        {engineMessage(lookup, { code: warning.code, params: warning.params ?? null, message: warning.message ?? warning.code })}
                      </span>
                    </p>
                  ))}
                  {row.refusal ? (
                    <p className="flex items-start gap-1.5">
                      <OctagonX aria-hidden className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                      <span>
                        <span className="font-medium">{t("cannot")}</span>{" "}
                        {engineMessage(lookup, { code: row.refusal.code, params: null, message: row.refusal.code })}
                      </span>
                    </p>
                  ) : null}
                  {row.verdict === "OK" ? <p className="text-muted-foreground">{t("ok")}</p> : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{chosen ? t("titleFor", { name: nameOf(chosen) }) : t("title", { count: pairs.length })}</DialogTitle>
          <DialogDescription>{chosen ? t("bodyRows") : t("body")}</DialogDescription>
        </DialogHeader>

        <OpenPasses date={date} absent={new Set((rows ?? []).map((row) => row.absentTeacherId))} onShowPasses={onShowPasses} />

        {chosen && judged.isError ? refused(judged.error, () => void judged.refetch()) : null}
        {chosen ? (judged.isError && !shown ? null : renderRows()) : renderRanking()}

        {chosen ? (
          <p className={cn("text-sm", counting && "text-muted-foreground")} aria-live="polite">
            {counting
              ? t("counting")
              : `${dropped > 0 ? `${t("dropped", { count: dropped })} ` : ""}${t("chosen", { count: taken.length, total: shown?.length ?? pairs.length })}`}
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={apply.isPending}>
            {tCommon("cancel")}
          </Button>
          {chosen ? (
            <Button variant="outline" onClick={() => setChosen(null)} disabled={apply.isPending}>
              {t("another")}
            </Button>
          ) : null}
          {chosen ? (
            <Button onClick={() => void submit()} disabled={taken.length === 0 || counting || judged.isError || apply.isPending} data-writes="DRIFT">
              {apply.isPending ? <Loader2 className="animate-spin" /> : <UserPlus />}
              {t("assign", { count: taken.length })}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
