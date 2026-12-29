"use client";

/*
 * Frågan före en ändring i Direkt som når familjer (P5, beslut 8). Fetched on its own, the first time a school is asked
 * (lib/use-direct-reach-ask.tsx): a question asked once per school belongs in no page's first load.
 *
 * It says what a change does (the published lessons move in the calendar at once), who gets the notice (the pupils of the lesson and their
 * guardians; the counts are the school's, not the change's), and offers the other way: utkast, where nothing reaches anybody until a
 * publish. "Fortsätt i Direkt" is the answer the gateway keeps; "Använd utkast" switches the school's mode (which also takes an old
 * answer back); Avbryt leaves everything as it was, the change included.
 *
 * A change that is not a hand edit (DirectReachChange) says what it does instead (g502 L-7): a room change sends the notice of a hand edit, a first-schedule run (F1c) may when it is allowed to move what stood, the others send none.
 */

import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiErrorText } from "@/lib/api-error-text";
import { useAcknowledgeDirectReach, type DirectReach, type DirectReachChange } from "@/lib/direct-reach";
import { useSwitchPublishMode } from "@/lib/publication-queries";

export interface DirectReachDialogProps {
  reach: DirectReach;
  /** What is about to be changed; a hand edit when it is not said. */
  change?: DirectReachChange;
  /** The school has answered: "Fortsätt i Direkt" was kept, or the school is in utkast now. */
  onAnswered: (answer: "DIRECT" | "DRAFT") => void;
  /** Avbryt, Escape or a click outside. */
  onDeclined: () => void;
}

export function DirectReachDialog({ reach, change = "edit", onAnswered, onDeclined }: DirectReachDialogProps) {
  const t = useTranslations("directReach");
  const tCommon = useTranslations("common");
  const acknowledge = useAcknowledgeDirectReach();
  const switchMode = useSwitchPublishMode();
  const busy = acknowledge.isPending || switchMode.isPending;

  const stay = async () => {
    try {
      await acknowledge.mutateAsync(reach.academicYearId);
      onAnswered("DIRECT");
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };
  const draft = async () => {
    try {
      await switchMode.mutateAsync("DRAFT");
      onAnswered("DRAFT");
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (!open && !busy ? onDeclined() : undefined)}>
      <DialogContent
        className="max-w-lg"
        closeDisabled={busy}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {/* A publication holds the period, and a school that has never published but went Direkt, Utkast, Direkt has one too: the BASELINE row counts as published (direct_reach_facts), so the sentence says a publication and not "the timetable is published" (g502 L-2). The gateway asks only with a period (lib/direct-reach.ts). */}
            {reach.period ? t(change === "edit" ? "published" : "period", { from: reach.period.from, to: reach.period.to }) : null}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <p>{change === "edit" ? t("who") : change === "rooms" ? t("rooms") : change === "holdRest" ? t("holdRest") : change === "firstSchedule" ? t("firstSchedule") : change === "firstScheduleUndo" ? t("firstScheduleUndo") : change === "teacherHandover" ? t("teacherHandover") : change === "teacherHandoverUndo" ? t("teacherHandoverUndo") : t("regenerate")}</p>
          {reach.audience ? (
            <p data-testid="direct-reach-audience">
              {t(change === "edit" || change === "rooms" ? "audience" : "audienceSeen", { pupils: reach.audience.pupils, guardians: reach.audience.guardians })}
            </p>
          ) : null}
          <p>{change === "kept" ? t("keptDraft") : t("draftOffer")}</p>
          <p className="text-muted-foreground">{t("onlyOnce")}</p>
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onDeclined} disabled={busy}>
            {tCommon("cancel")}
          </Button>
          {change === "kept" ? null : (
            <Button variant="outline" onClick={() => void draft()} disabled={busy}>
              {switchMode.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : null}
              {t("useDraft")}
            </Button>
          )}
          <Button onClick={() => void stay()} disabled={busy}>
            {acknowledge.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : null}
            {t("stayDirect")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
