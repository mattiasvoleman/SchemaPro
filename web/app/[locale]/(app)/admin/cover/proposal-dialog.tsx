"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, RefreshCw } from "lucide-react";
import type { MessageLookup } from "@/lib/engine-message";
import { useApplyProposal, useDayProposal } from "@/lib/cover-queries";
import type { DayProposal } from "@/lib/cover-types";
import { coverErrorText, errorCode, pairKey } from "@/lib/cover-view";
import { ProposalItems, ProposalUnassigned, type ProposalNames } from "./proposal-rows";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface ProposalDialogProps extends ProposalNames {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  date: string;
  dateText: string;
}

/** The items the admin keeps: every proposed one, until unticked. */
export function keptItems(proposal: Pick<DayProposal, "items">, unticked: ReadonlySet<string>) {
  return proposal.items
    .filter((item) => !unticked.has(pairKey(item)))
    .map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId }));
}

/**
 * "Fördela dagen" (aSc's whole-day generate): one proposal for every open
 * lesson of the day, by the same hard rules as the suggestions, reviewed here
 * and applied in ONE transaction.
 *
 * The admin unticks what they do not want — any subset of a valid proposal is
 * valid, because every rule is monotone (spec §5.1) — or leaves a person out
 * and asks again. Apply sends the proposal's basis back; when the day moved
 * in between (COVER_PROPOSAL_STALE) nothing is applied and a fresh proposal
 * is computed.
 */
export function ProposalDialog({
  open,
  onOpenChange,
  date,
  dateText,
  lessonText,
  absentName,
  nameOf,
}: ProposalDialogProps) {
  const t = useTranslations("coverProposal");
  const tErrors = useTranslations("coverErrors") as unknown as MessageLookup;
  const tCommon = useTranslations("common");
  const propose = useDayProposal();
  const apply = useApplyProposal();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [unticked, setUnticked] = useState<Set<string>>(new Set());

  const run = (exclude: string[]) => {
    setUnticked(new Set());
    propose.mutate(
      { date, excludeUserIds: exclude },
      { onError: (error) => toast.error(coverErrorText(tErrors, error, tCommon)) },
    );
  };

  useEffect(() => {
    if (!open) return;
    setExcluded([]);
    run([]);
    // A fresh proposal each time the dialog opens, for the date it opens on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, date]);

  const proposal = propose.data;
  const kept = proposal ? keptItems(proposal, unticked) : [];

  const exclude = (userId: string) => {
    const next = [...excluded, userId];
    setExcluded(next);
    run(next);
  };

  const submit = async () => {
    if (!proposal || kept.length === 0) return;
    try {
      const result = await apply.mutateAsync({ date, basis: proposal.basis, items: kept });
      toast.success(result.alreadyApplied ? t("alreadyApplied", { count: result.alreadyApplied }) : t("applied", { count: result.applied }));
      onOpenChange(false);
    } catch (error) {
      // One transaction, so a run out of time saved nothing: the general sentence would send the reader to look for what was.
      toast.error(errorCode(error) === "TRANSACTION_TIMED_OUT" ? t("timedOut") : coverErrorText(tErrors, error, tCommon));
      if (errorCode(error) === "COVER_PROPOSAL_STALE") run(excluded);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("title", { date: dateText })}</DialogTitle>
          <DialogDescription>{t("body")}</DialogDescription>
        </DialogHeader>

        {/* A failed proposal says so in the dialog too, not only in the toast
            that names its cause: an empty body read as "nothing to do". */}
        {propose.isError ? (
          <LoadError variant="inline" title={t("failed")} hint={t("failedHint")} />
        ) : propose.isPending || !proposal ? (
          <div aria-busy="true">
            <Skeleton className="h-40 w-full" />
          </div>
        ) : proposal.items.length === 0 && proposal.unassigned.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <div className="space-y-4">
            {proposal.items.length > 0 ? (
              <ProposalItems
                items={proposal.items}
                label={t("itemsLabel")}
                unticked={unticked}
                onTick={(item, ticked) =>
                  setUnticked((current) => {
                    const next = new Set(current);
                    if (ticked) next.delete(pairKey(item));
                    else next.add(pairKey(item));
                    return next;
                  })
                }
                onExclude={exclude}
                excludeDisabled={propose.isPending}
                lessonText={lessonText}
                absentName={absentName}
                nameOf={nameOf}
              />
            ) : null}
            {proposal.unassigned.length > 0 ? <ProposalUnassigned entries={proposal.unassigned} lessonText={lessonText} /> : null}
            {excluded.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("excludedNote", { names: excluded.map(nameOf).join(", ") })}
              </p>
            ) : null}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => run(excluded)} disabled={propose.isPending || apply.isPending}>
            <RefreshCw />
            {t("recompute")}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={kept.length === 0 || apply.isPending || propose.isPending}
            data-writes="DRIFT"
          >
            {apply.isPending ? <Loader2 className="animate-spin" /> : null}
            {t("apply", { count: kept.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
