"use client";

import { useId, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowRight, Layers, Loader2 } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { ApiError } from "@/lib/api";
import { firstFailedKey, isActiveRun, isApplicable, requestErrorKey, runErrorText } from "@/lib/candidates/labels";
import type { CandidatesOverview } from "@/lib/candidates/types";
import type { AcademicYear } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { LoadError } from "@/components/ui/load-error";
import { NativeSelect } from "@/components/ui/native-select";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { useStartCandidates } from "./use-schedule-candidates";
import { useHandoverQuestion } from "./handover-posts";

/** 2–4 candidates (the gateway's bounds); three unless the admin says otherwise. */
const COUNTS = [2, 3, 4] as const;

/** The compare page for the year on screen: next year's needs saying, this year's is the default. */
export function candidatesHref(year: AcademicYear | null): string {
  return `/admin/generate/candidates${year && !year.isActive ? `?year=${encodeURIComponent(year.id)}` : ""}`;
}

export interface CandidatesSectionProps {
  year: AcademicYear | null;
  /** useScheduleCandidates(year), read by the page: the Generera button waits on it too. */
  overview: {
    data?: CandidatesOverview;
    isLoading: boolean;
    isError: boolean;
    /** Reads the runs again: the mode's button asks before it decides whether there is a set to replace. */
    refetch?: () => Promise<{ data?: CandidatesOverview } | undefined>;
  };
  /** The checklist above is met and answered: what Generera itself needs. */
  canStart: boolean;
  /** A Generera job of the year is running; the gateway refuses a start meanwhile (GENERATE_RUNNING). */
  generating: boolean;
  /** The page's optimisation profile: the first candidate is Generera's own request. */
  weights: Record<string, number>;
  /** The school has Bästa möjliga schema on (Skolregler): the section offers "Ta fram bästa möjliga". */
  bestEffort?: boolean;
}

/**
 * Schemaförslag on /admin/generate: start a run, see how the newest one
 * stands, go to the comparison. Small and static on purpose — the
 * comparison, its håltimmar and its week view are the compare page's, which
 * has a budget of its own.
 */
export function CandidatesSection({
  year,
  overview,
  canStart,
  generating,
  weights,
  bestEffort = false,
}: CandidatesSectionProps) {
  const t = useTranslations("scheduleCandidates");
  const tEngine = useTranslations("engineMessages");
  const locale = useLocale();
  const start = useStartCandidates();
  const [count, setCount] = useState<number>(3);
  const countId = useId();
  const reasonId = useId();
  const statusId = useId();
  const bestEffortHintId = useId();
  const [confirmingReplace, setConfirmingReplace] = useState(false);
  /** How many proposals the question names: the count at the moment it was asked, not whatever the cache says later. */
  const [replaceCount, setReplaceCount] = useState(0);
  const [checking, setChecking] = useState(false);
  /** A proposal lays the whole year with today's teachers, so a year with posts that change teacher ahead is asked first, as before Generera. */
  const handovers = useHandoverQuestion(year?.id ?? null);

  const runDate = useMemo(
    () =>
      new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  );

  const latest = overview.data?.latest ?? null;
  const active = isActiveRun(latest?.run.status);
  const hasBatch = Boolean(overview.data?.batch ?? latest);
  /**
   * The proposals a run of the mode would replace: the newest finished run's,
   * the ones the page counts as ready. A run that succeeds deletes the year's
   * other finished runs with their proposals (the gateway's removeFinished),
   * and a candidate of the mode is ONE, so an admin who had compared two to
   * four would lose them to a button that says nothing of it. A run that
   * fails leaves them.
   */
  const readyIn = (data: CandidatesOverview | undefined) => data?.batch?.candidates.filter(isApplicable).length ?? 0;
  const savedProposals = readyIn(overview.data);

  const run = async () => {
    if (!year) return;
    try {
      await start.mutateAsync({ academicYearId: year.id, count, weights });
      toast.success(t("section.started"));
    } catch (error) {
      toast.error(t(requestErrorKey(error instanceof ApiError ? error : null, "start")));
    }
  };

  /*
   * Bästa möjliga schema: ONE candidate, so no count; the page's profile is the
   * run's base as for the first of a batch. It needs no earlier schema (the
   * week Generera refused is the one it is for), which is why nothing here
   * waits for a draft.
   */
  const runBestEffort = async () => {
    if (!year) return;
    try {
      await start.mutateAsync({ academicYearId: year.id, mode: "BEST_EFFORT", weights });
      toast.success(t("section.startedBestEffort"));
    } catch (error) {
      toast.error(t(requestErrorKey(error instanceof ApiError ? error : null, "start")));
    }
  };
  const startingBestEffort = start.isPending && start.variables?.mode === "BEST_EFFORT";
  /**
   * The mode's button: asks first when there are saved proposals to replace,
   * starts at once when there are none. The runs are read AGAIN before it
   * decides: the picture on screen can be older than the click (the query is
   * fresh for 30 s, does not refetch on focus and polls only while a run is
   * active), and another tab or administrator may have finished a run since,
   * whose set this start would delete without a word (review of #285, round 2).
   * A read that fails leaves the picture there is.
   */
  const askBestEffort = async () => {
    setChecking(true);
    try {
      let saved = savedProposals;
      if (overview.refetch) {
        try {
          const fresh = await overview.refetch();
          if (fresh?.data) saved = readyIn(fresh.data);
        } catch {
          // The cached picture is the best there is.
        }
      }
      if (saved > 0) {
        setReplaceCount(saved);
        setConfirmingReplace(true);
      } else {
        await runBestEffort();
      }
    } finally {
      setChecking(false);
    }
  };
  const startDisabled = !year || !canStart || generating || active || start.isPending;

  /*
   * One reason beside the button, the first that holds: a greyed button
   * with no sentence next to it is one people click at and then call
   * support about (the generate page's own rule).
   */
  const reason = generating
    ? t("section.blockedGenerating")
    : !canStart
      ? t("section.blockedPrerequisites")
      : null;

  const status = (() => {
    if (!latest) return t("status.none");
    const { run: latestRun, candidates } = latest;
    const when = runDate.format(new Date(latestRun.finishedAt ?? latestRun.createdAt));
    switch (latestRun.status) {
      case "PENDING":
        return t("status.PENDING");
      case "RUNNING":
        return t("status.RUNNING", { done: latestRun.progress, total: latestRun.requested });
      case "CANCELLING":
        return t("status.CANCELLING");
      case "SUCCEEDED": {
        const applied = candidates.find((candidate) => candidate.id === latestRun.appliedCandidateId);
        return [
          t("status.SUCCEEDED", { count: candidates.filter(isApplicable).length, date: when }),
          applied ? t("status.applied", { ordinal: applied.ordinal }) : null,
        ]
          .filter(Boolean)
          .join(" ");
      }
      default: {
        // Nothing is listed on this page: what stopped the first candidate
        // is on the compare page, so its sentence promises nothing below.
        const why =
          latestRun.errorCode === "CANDIDATES_FIRST_FAILED"
            ? t(firstFailedKey(candidates.find((candidate) => candidate.ordinal === 1), false))
            : runErrorText(t, tEngine, latestRun);
        return `${t("status.FAILED", { date: when })} ${why}`;
      }
    }
  })();

  return (
    <SectionCard
      id="candidates"
      title={t("section.title")}
      icon={Layers}
      description={
        <>
          {t("section.description")} {t("section.retention")}
        </>
      }
      footer={
        <div className="flex w-full flex-wrap items-end justify-end gap-3">
          {reason ? (
            <p id={reasonId} className="mr-auto max-w-prose text-sm text-foreground">
              {reason}
            </p>
          ) : null}
          {/* The count belongs to the start, and goes with it for a profile that does not write SCHEMALAGGNING. */}
          <div className="space-y-1" data-writes="SCHEMALAGGNING">
            <Label htmlFor={countId}>{t("section.count")}</Label>
            <NativeSelect
              id={countId}
              className="w-24"
              value={count}
              onChange={(event) => setCount(Number(event.target.value))}
              disabled={active || start.isPending}
            >
              {COUNTS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </NativeSelect>
          </div>
          <Button
            // POST candidates is SCHEMALAGGNING's: hidden from a profile that
            // does not write it (Läsbehörighet's läsare among them).
            data-writes="SCHEMALAGGNING"
            variant="outline"
            className="w-full sm:w-auto"
            disabled={startDisabled || handovers.checking}
            onClick={() => void handovers.ask(run)}
            aria-describedby={reason ? reasonId : active ? statusId : undefined}
          >
            {start.isPending && !startingBestEffort ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
            {start.isPending && !startingBestEffort ? t("section.starting") : t("section.start")}
          </Button>
          {bestEffort ? (
            <Button
              data-writes="SCHEMALAGGNING"
              variant="outline"
              className="w-full sm:w-auto"
              disabled={startDisabled || checking || handovers.checking}
              onClick={() => void handovers.ask(askBestEffort)}
              aria-describedby={[reason ? reasonId : active ? statusId : null, bestEffortHintId]
                .filter(Boolean)
                .join(" ")}
            >
              {startingBestEffort ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
              {startingBestEffort ? t("section.starting") : t("section.startBestEffort")}
            </Button>
          ) : null}
        </div>
      }
    >
      {overview.isLoading ? (
        <div aria-busy="true">
          <Skeleton className="h-6 w-full" />
        </div>
      ) : overview.isError && overview.data === undefined ? (
        <LoadError variant="inline" title={t("section.loadFailed")} hint={t("section.loadFailedHint")} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm">
          {/* Polite, not a status role: the page's own status notices are the news. */}
          <p id={statusId} aria-live="polite" className="text-foreground">
            {active ? <Loader2 className="mr-1.5 inline size-4 animate-spin" aria-hidden="true" /> : null}
            {status}
          </p>
          {hasBatch ? (
            <Button asChild variant="outline" size="sm">
              <Link href={candidatesHref(year)}>
                {t("section.compare")}
                <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
          ) : null}
        </div>
      )}
      {bestEffort ? (
        // The button's description, and not part of the card's lead: the lead
        // is for the ordinary proposals, and this is read by those who turned
        // the mode on and want to know what pressing it does. Same writes as
        // the button: a reader who has none is not told about a button they
        // are not given.
        <p id={bestEffortHintId} data-writes="SCHEMALAGGNING" className="max-w-prose text-sm text-muted-foreground">
          {t("section.bestEffortHint")}
        </p>
      ) : null}
      {handovers.question}
      {/* The mode's button asks before it replaces the saved proposals; a portal, so it sits wherever. */}
      <ConfirmDialog
        open={confirmingReplace}
        onOpenChange={setConfirmingReplace}
        title={t("section.replaceBestEffortTitle")}
        description={t("section.replaceBestEffortBody", { count: replaceCount })}
        confirmLabel={t("section.replaceBestEffortConfirm")}
        loading={startingBestEffort}
        onConfirm={async () => {
          await runBestEffort();
          setConfirmingReplace(false);
        }}
      />
    </SectionCard>
  );
}
