"use client";

/*
 * De fasta städningarna (P3b): the three nightly cleanings that touch records about people (absence statistics, the export's order row, the
 * reporting reminders' ledger), which a school can pause. They are paused for every school from 2027-01-01 until it decides, because what they
 * remove cannot be restored while a record that is kept can be gallrad later. The page says which of the two the school is in, and the one
 * decision is made in a dialog that says what turning them on does.
 *
 * The state shown is the database's (`runsToday`), not the page's own reading of the date.
 */

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import type { MessageLookup } from "@/lib/engine-message";
import { formatRetentionDay, formatRetentionInstant, type FixedCleanings, type FixedCleaningsWaiting } from "@/lib/retention-types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Notice } from "@/components/ui/notice";
import { SectionCard } from "@/components/ui/section-card";
import { retentionErrorText, useDecideFixedCleanings } from "./use-retention";

type Choice = "PAUSE" | "RUN";

/** What the cleanings would remove, said as the database counted it; null when nothing is older than their time. */
function waitingText(t: ReturnType<typeof useTranslations>, waiting: FixedCleaningsWaiting, key: "waitingPaused" | "waitingRun"): string | null {
  if (waiting.absenceMonths + waiting.exportOrders + waiting.reminders === 0) return null;
  return t(key, { absence: waiting.absenceMonths, orders: waiting.exportOrders, reminders: waiting.reminders });
}

export function FixedCleaningsCard({ value, timeZone }: { value: FixedCleanings; timeZone: string }) {
  const t = useTranslations("dataProtection.fixedCleanings");
  const tTop = useTranslations("dataProtection");
  const locale = useLocale();
  const [editing, setEditing] = useState(false);
  const decision = value.decision;
  const from = formatRetentionDay(value.pausedFrom, locale);
  const held = value.runsToday ? null : waitingText(t, value.waiting, "waitingPaused");

  return (
    <SectionCard id="fixed-cleanings" title={t("title")} description={t("body")}>
      <div className="space-y-4 text-sm">
        <div>
          <h3 className="font-medium">{t("itemsTitle")}</h3>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            <li>{t("itemAbsence")}</li>
            <li>{t("itemExport")}</li>
            <li>{t("itemReminders")}</li>
          </ul>
        </div>
        <p className="max-w-prose text-muted-foreground">{t("continues")}</p>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={value.runsToday ? "warning" : "secondary"}>{t(value.runsToday ? "stateRuns" : "statePaused")}</Badge>
            </div>
            {decision ? (
              <p className="text-muted-foreground">
                {t("decidedAt", { when: formatRetentionInstant(decision.decidedAt, locale, timeZone) })}
                {decision.reference ? ` ${t("reference", { reference: decision.reference })}` : ""}
              </p>
            ) : (
              <p className="text-muted-foreground">{t(value.runsToday ? "stateRunsUntil" : "statePausedByDefault", { from })}</p>
            )}
            {held ? <p className="text-muted-foreground">{held}</p> : null}
          </div>
          {/* The deciders' page (PAGE_GATES DECIDES); the gateway asks the same of the decision (@Decides). */}
          <Button type="button" variant="outline" size="sm" className="shrink-0 self-start" data-writes="DECIDES" onClick={() => setEditing(true)} aria-label={t("changeLabel")}>
            {tTop("change")}
          </Button>
        </div>

        <div>
          <h3 className="font-medium">{t("historyTitle")}</h3>
          {value.history.length === 0 ? (
            <p className="mt-1 text-muted-foreground">{t("historyEmpty")}</p>
          ) : (
            <ul className="mt-1 space-y-0.5">
              {value.history.map((entry) => (
                <li key={`${entry.decidedAt}-${entry.runs}`}>
                  {formatRetentionInstant(entry.decidedAt, locale, timeZone)}: {t(entry.runs ? "historyRun" : "historyPause")},{" "}
                  {entry.decidedBy ? t("historyBy", { name: entry.decidedBy }) : t("historyByUnknown")}
                  {entry.reference ? `. ${t("reference", { reference: entry.reference })}` : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {/* Mounted only while open, so it starts from the decision in force each time. */}
      {editing ? <DecisionDialog value={value} onClose={() => setEditing(false)} /> : null}
    </SectionCard>
  );
}

function DecisionDialog({ value, onClose }: { value: FixedCleanings; onClose: () => void }) {
  const t = useTranslations("dataProtection.fixedCleanings");
  const tTop = useTranslations("dataProtection");
  const tErrors = useTranslations("dataProtection.errors") as unknown as MessageLookup;
  const tCommon = useTranslations("common");
  const decide = useDecideFixedCleanings();
  // The decision in force, and "pause" for a school that has none: the choice that removes nothing is the one a click that changes nothing records (turning the cleanings on is
  // the school's own act, behind the warning). A school with no decision that runs them today still gets "pause" first; saving it is the school's decision to hold them.
  const initial: Choice = value.decision?.runs ? "RUN" : "PAUSE";
  const [choice, setChoice] = useState<Choice>(initial);
  const [reference, setReference] = useState(value.decision?.reference ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  // A school with no decision has a state of the day; saving the same state still records the school's decision, so the dialog is never "unchanged" for it.
  const unchanged = value.decision !== null && choice === (value.decision.runs ? "RUN" : "PAUSE") && reference.trim() === (value.decision.reference ?? "");
  const turnsOn = choice === "RUN";

  const save = async () => {
    setProblem(null);
    try {
      await decide.mutateAsync({ runs: turnsOn, ...(reference.trim() ? { reference: reference.trim() } : {}) });
      toast.success(t("saved"));
      onClose();
    } catch (error) {
      setProblem(retentionErrorText(tErrors, error, tCommon("error")));
    }
  };

  return (
    <Dialog open onOpenChange={(next) => (decide.isPending || next ? undefined : onClose())}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("dialogTitle")}</DialogTitle>
          <DialogDescription>{t("dialogBody")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <FormField id="fixed-cleanings-choice" label={t("choiceLabel")}>
            <NativeSelect value={choice} onChange={(event) => setChoice(event.target.value as Choice)}>
              <option value="PAUSE">{t("choicePause")}</option>
              <option value="RUN">{t("choiceRun")}</option>
            </NativeSelect>
          </FormField>
          <FormField id="fixed-cleanings-reference" label={tTop("referenceLabel")} hint={tTop("referenceHint")} optional>
            <Input value={reference} maxLength={200} onChange={(event) => setReference(event.target.value)} />
          </FormField>
          {turnsOn ? (
            <Notice tone="warning" title={t("runWarningTitle")}>
              {t("runWarning")} {waitingText(t, value.waiting, "waitingRun") ?? t("waitingNothing")}
            </Notice>
          ) : null}
          {problem ? <Notice tone="destructive">{problem}</Notice> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={decide.isPending}>
            {tCommon("cancel")}
          </Button>
          <Button variant={turnsOn ? "destructive" : "default"} onClick={save} disabled={decide.isPending || unchanged}>
            {decide.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            {decide.isPending ? tCommon("saving") : tTop("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
