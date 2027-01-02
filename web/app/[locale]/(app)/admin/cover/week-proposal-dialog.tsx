"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, RefreshCw } from "lucide-react";
import type { MessageLookup } from "@/lib/engine-message";
import { useApplyWeek, useWeekProposal } from "@/lib/cover-queries";
import type { WeekProposal } from "@/lib/cover-types";
import { coverErrorText, errorCode, errorParams, pairKey } from "@/lib/cover-view";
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
import { OpenPasses } from "./open-passes";
import { keptItems } from "./proposal-dialog";
import { ProposalItems, ProposalUnassigned, type ProposalNames } from "./proposal-rows";

export interface WeekProposalDialogProps extends ProposalNames {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Any day of the week. */
  date: string;
  week: number;
  /** "onsdag 14 januari". */
  dayText: (date: string) => string;
  onShowPasses: () => void;
}

/** The days the proposal says something about, in order. */
export function daysOf(proposal: WeekProposal): string[] {
  return [...new Set([...proposal.items, ...proposal.unassigned, ...proposal.asked].map((entry) => entry.date))].sort();
}

/**
 * "Fördela veckan": the day's dialog over every day left of the week, grouped by day and written in one press. A row with a question still out is
 * listed with who is asked, not proposed. When a day moved, or a row no longer goes with the rest, nothing is written, the week is computed again
 * and the dialog says which day or which row it was.
 */
export function WeekProposalDialog({
  open,
  onOpenChange,
  date,
  week,
  dayText,
  lessonText,
  absentName,
  nameOf,
  onShowPasses,
}: WeekProposalDialogProps) {
  const t = useTranslations("coverProposal");
  const tErrors = useTranslations("coverErrors") as unknown as MessageLookup;
  const tCommon = useTranslations("common");
  const propose = useWeekProposal();
  const apply = useApplyWeek();
  const [excluded, setExcluded] = useState<string[]>([]);
  /** The rows unticked, by pair: who was proposed when it was. A week computed again leaves the row unticked as long as it names the same person. */
  const [dropped, setDropped] = useState<ReadonlyMap<string, string>>(new Map());
  /** Why the last press wrote nothing, when it was the week that had moved. */
  const [moved, setMoved] = useState<string | null>(null);

  const run = (exclude: string[]) => {
    propose.mutate(
      { date, excludeUserIds: exclude },
      { onError: (error) => toast.error(coverErrorText(tErrors, error, tCommon)) },
    );
  };

  useEffect(() => {
    if (!open) return;
    setExcluded([]);
    setMoved(null);
    setDropped(new Map());
    run([]);
    // A fresh proposal each time the dialog opens, for the week it opens on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, date]);

  const proposal = propose.data;
  const unticked = new Set(proposal?.items.filter((item) => dropped.get(pairKey(item)) === item.userId).map(pairKey));
  const kept = proposal ? keptItems(proposal, unticked) : [];
  const over = proposal !== undefined && proposal.rows > proposal.cap;

  const exclude = (userId: string) => {
    const next = [...excluded, userId];
    setExcluded(next);
    run(next);
  };

  const submit = async () => {
    if (!proposal || kept.length === 0) return;
    setMoved(null);
    try {
      const result = await apply.mutateAsync({ date, basis: proposal.basis, items: kept });
      toast.success(result.alreadyApplied ? t("alreadyApplied", { count: result.alreadyApplied }) : t("applied", { count: result.applied }));
      onOpenChange(false);
    } catch (error) {
      if (errorCode(error) === "COVER_PROPOSAL_STALE") {
        const { lessonId, date: day } = errorParams(error);
        // A row may be refused because one before it was unticked, and the later day was counted as though it had been written.
        const hint = unticked.size > 0 ? ` ${t("week.staleUnticked")}` : "";
        setMoved(
          lessonId && day
            ? t("week.staleRow", { day: dayText(String(day)), lesson: lessonText(String(lessonId)) }) + hint
            : day
              ? t("week.staleDay", { day: dayText(String(day)) })
              : t("week.stale"),
        );
        run(excluded);
        return;
      }
      toast.error(errorCode(error) === "TRANSACTION_TIMED_OUT" ? t("timedOut") : coverErrorText(tErrors, error, tCommon));
    }
  };

  // A whole week's notices take a while: the dialog stays until the answer has come, and the button takes no second press meanwhile.
  return (
    <Dialog open={open} onOpenChange={(next) => (apply.isPending ? undefined : onOpenChange(next))}>
      <DialogContent className="max-w-2xl" closeDisabled={apply.isPending}>
        <DialogHeader>
          <DialogTitle>{t("week.title", { week })}</DialogTitle>
          <DialogDescription>{t("week.body")}</DialogDescription>
        </DialogHeader>

        {moved ? (
          <div role="alert">
            <Notice tone="warning">{moved}</Notice>
          </div>
        ) : null}

        {propose.isError ? (
          <LoadError variant="inline" title={t("failed")} hint={t("failedHint")} />
        ) : propose.isPending || !proposal ? (
          <div aria-busy="true">
            <Skeleton className="h-40 w-full" />
          </div>
        ) : (
          <div className="space-y-4">
            {over ? <p className="text-sm">{t("week.tooMany", { count: proposal.rows, cap: proposal.cap })}</p> : null}
            {!over && daysOf(proposal).length === 0 ? <p className="text-sm text-muted-foreground">{t("week.empty")}</p> : null}
            {daysOf(proposal).map((day) => {
              const items = proposal.items.filter((item) => item.date === day);
              const unassigned = proposal.unassigned.filter((entry) => entry.date === day);
              const asked = proposal.asked.filter((entry) => entry.date === day);
              return (
                <section key={day} className="space-y-2">
                  <h3 className="text-sm font-semibold first-letter:uppercase">{dayText(day)}</h3>
                  {items.length > 0 ? (
                    <ProposalItems
                      items={items}
                      label={t("week.itemsLabel", { day: dayText(day) })}
                      unticked={unticked}
                      onTick={(item, ticked) =>
                        setDropped((current) => {
                          const next = new Map(current);
                          if (ticked) next.delete(pairKey(item));
                          else next.set(pairKey(item), item.userId);
                          return next;
                        })
                      }
                      onExclude={exclude}
                      excludeDisabled={propose.isPending || apply.isPending}
                      lessonText={lessonText}
                      absentName={absentName}
                      nameOf={nameOf}
                    />
                  ) : null}
                  {unassigned.length > 0 ? <ProposalUnassigned heading="h4" entries={unassigned} lessonText={lessonText} /> : null}
                  {asked.length > 0 ? (
                    <div className="space-y-1">
                      <h4 className="text-sm font-semibold">{t("week.askedTitle", { count: asked.length })}</h4>
                      <ul className="space-y-1 text-sm">
                        {asked.map((entry) => (
                          <li key={pairKey(entry)}>
                            <span className="font-medium">{lessonText(entry.lessonId)}</span>
                            {" – "}
                            <span className="text-muted-foreground">{t("week.asked", { names: entry.userIds.map(nameOf).join(", ") })}</span>
                          </li>
                        ))}
                      </ul>
                      <p className="text-xs text-muted-foreground">{t("week.askedNote")}</p>
                    </div>
                  ) : null}
                </section>
              );
            })}
            {excluded.length > 0 ? (
              <p className="text-xs text-muted-foreground">{t("excludedNote", { names: excluded.map(nameOf).join(", ") })}</p>
            ) : null}
            <OpenPasses date={date} onShowPasses={onShowPasses} />
          </div>
        )}

        {/* There from the start, so that the words put in it are read out. */}
        <p role="status" className={apply.isPending ? "text-sm text-muted-foreground" : "sr-only"}>
          {apply.isPending ? t("week.writing") : null}
        </p>

        <DialogFooter>
          <Button variant="outline" onClick={() => run(excluded)} disabled={propose.isPending || apply.isPending}>
            <RefreshCw />
            {t("recompute")}
          </Button>
          <Button onClick={() => void submit()} disabled={kept.length === 0 || apply.isPending || propose.isPending} data-writes="DRIFT">
            {apply.isPending ? <Loader2 className="animate-spin" /> : null}
            {t("apply", { count: kept.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
