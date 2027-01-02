"use client";

// Aktivera läsåret: the preview of who moves where, then the move.
//
// The rollover in spring created next year's classes empty; the pupils are
// still in this year's, because attendance builds its rosters from a pupil's
// home class and the old year is still being taught. Activation is where they
// move — 7A's pupils into 8A, the nians out — so it is the one step in the
// rollover that changes what pupils and guardians see. Hence a preview first,
// the same plan the gateway will execute, named: the graduates and the pupils
// left without a class are listed by name (from usePeople — the gateway sends
// ids only, so no pupil's name ever sits in a response it logs), because
// "3 utan klass" is a number an admin can do nothing with.
//
// The execute takes the preview's hash. Anything that changed in between —
// a pupil moved, a class renamed — is a 409, nobody is moved, and the preview
// below is fetched again (useActivateYear invalidates it either way).
//
// Where pupils graduated, the dialog stays open on one more step: ending them,
// with their last school day (components/people/left-school.tsx, fetched then).
// The activation is done by then; "Inte nu" leaves them for Personer.

import { Suspense, lazy, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowRight } from "lucide-react";
import { useGroups, usePeople } from "@/lib/queries";
import type { MessageLookup } from "@/lib/engine-message";
import type { ActivationPreview } from "@/lib/types";
import {
  useActivateYear,
  useActivationPreview,
} from "./use-year-activation";
import { Button } from "@/components/ui/button";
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
import { problemText, yearErrorText } from "./year-messages";

const LeftAfterActivation = lazy(() =>
  import("@/components/people/left-school").then((module) => ({ default: module.LeftAfterActivation })),
);

interface ActivationDialogProps {
  year: { id: string; name: string } | null;
  onOpenChange: (open: boolean) => void;
}

export function ActivationDialog({ year, onOpenChange }: ActivationDialogProps) {
  const t = useTranslations("years");
  const tCommon = useTranslations("common");
  const tProblems = useTranslations("years.problems") as unknown as MessageLookup;
  const tErrors = useTranslations("years.errors") as unknown as MessageLookup;
  const preview = useActivationPreview(year?.id ?? null);
  const activate = useActivateYear();
  const pending = activate.isPending;
  const plan = preview.data;
  // A year that takes the flag but no pupils: made by hand on Kom igång, or
  // with a chain nobody's class is in. Its activation leaves every pupil in
  // the classes of a year that stops being the active one — their rosters,
  // their schedule, what guardians see — which is C1's harm without the
  // date check (no chain, no "too early"). Said in so many words, and
  // confirmed separately; rolling the active year over is usually what was
  // meant.
  const strands =
    plan !== undefined &&
    !plan.year.isActive &&
    plan.currentlyActive !== null &&
    plan.moves.length === 0 &&
    plan.graduates.count === 0 &&
    plan.unplaced.count === 0 &&
    plan.otherOrNone > 0;
  const [understood, setUnderstood] = useState(false);
  /** The graduates of the activation just made: the dialog's second step. */
  const [graduates, setGraduates] = useState<{ studentIds: string[]; ended: { id: string; name: string; endDate: string } } | null>(null);
  /** The step is ending them: the dialog stays until it has. */
  const [ending, setEnding] = useState(false);

  const confirm = async () => {
    if (!year || !plan) return;
    try {
      const result = await activate.mutateAsync({ yearId: year.id, planHash: plan.planHash });
      toast.success(
        t("activated", {
          name: result.year.name,
          moved: result.moved,
          graduated: result.graduated,
          unplaced: result.unplaced,
        }),
      );
      // The activation's own count, and the ids the admin was shown, under the läsår that was the active one: where a
      // läsår between them was skipped, the nearest before the activated one is not the one the pupils went out of.
      const ended = plan.chain.find((previous) => previous.id === plan.currentlyActive?.id) ?? plan.chain[0];
      if (result.graduated > 0 && ended) setGraduates({ studentIds: plan.graduates.studentIds, ended });
      else onOpenChange(false);
    } catch (error) {
      toast.error(yearErrorText(tErrors, error, tCommon));
    }
  };

  if (graduates !== null) {
    return (
      <Dialog open={year !== null} onOpenChange={(open) => (ending ? undefined : onOpenChange(open))}>
        <DialogContent
          className="max-w-lg"
          closeDisabled={ending}
          onEscapeKeyDown={(event) => {
            if (ending) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (ending) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("graduatedTitle")}</DialogTitle>
            <DialogDescription>{t("graduatedIntro", { count: graduates.studentIds.length })}</DialogDescription>
          </DialogHeader>
          <Suspense fallback={<Skeleton className="h-32 w-full" />}>
            <LeftAfterActivation studentIds={graduates.studentIds} ended={graduates.ended} onDone={() => onOpenChange(false)} onBusy={setEnding} />
          </Suspense>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={ending}>
              {t("graduatedLater")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={year !== null} onOpenChange={(open) => (!pending ? onOpenChange(open) : undefined)}>
      <DialogContent
        className="max-w-2xl"
        closeDisabled={pending}
        onEscapeKeyDown={(event) => {
          if (pending) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("activationTitle", { name: year?.name ?? "" })}</DialogTitle>
          <DialogDescription>
            {plan
              ? plan.year.isActive
                ? t("activationAlreadyActive", { name: plan.year.name })
                : strands && plan.currentlyActive
                  ? t("activationStrands", {
                      name: plan.year.name,
                      from: plan.currentlyActive.name,
                      count: plan.otherOrNone,
                    })
                  : plan.currentlyActive
                  ? t("activationHandOver", { name: plan.year.name, from: plan.currentlyActive.name })
                  : t("activationFirst", { name: plan.year.name })
              : t("activationIntro")}
          </DialogDescription>
        </DialogHeader>

        {preview.isLoading ? (
          <div className="space-y-2" aria-busy="true">
            <Skeleton className="h-6 w-2/3" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : preview.isError ? (
          <Notice tone="destructive">{yearErrorText(tErrors, preview.error, t("previewFailed"))}</Notice>
        ) : plan ? (
          <ActivationPlanView plan={plan} problemText={(problem) => problemText(tProblems, problem)} />
        ) : null}

        {strands ? (
          <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
            <input
              id="activation-strands"
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={understood}
              onChange={(event) => setUnderstood(event.target.checked)}
            />
            <label htmlFor="activation-strands">{t("activationStrandsConfirm", { count: plan!.otherOrNone })}</label>
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            {tCommon("cancel")}
          </Button>
          <Button
            onClick={() => void confirm()}
            disabled={!plan || plan.blocking || pending || preview.isFetching || (strands && !understood)}
            data-writes="PLANERING"
          >
            {pending
              ? tCommon("saving")
              : plan?.year.isActive
                ? t("moveStragglersConfirm")
                : t("activateConfirm", { name: year?.name ?? "" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The plan, as the admin reads it: refusals first, then moves, then who leaves. */
export function ActivationPlanView({
  plan,
  problemText,
}: {
  plan: ActivationPreview;
  problemText: (problem: ActivationPreview["problems"][number]) => string;
}) {
  const t = useTranslations("years");
  const { data: people } = usePeople();
  const { data: groups } = useGroups();
  const [showGraduates, setShowGraduates] = useState(false);

  const nameOf = useMemo(() => {
    const byId = new Map((people ?? []).map((person) => [person.id, `${person.firstName} ${person.lastName}`]));
    return (id: string) => byId.get(id) ?? t("unknownPupil");
  }, [people, t]);
  const groupName = (id: string) => groups?.find((group) => group.id === id)?.name ?? "—";
  const byName = (a: string, b: string) => nameOf(a).localeCompare(nameOf(b), "sv");

  return (
    <div className="space-y-4 text-sm">
      {plan.problems.length > 0 ? (
        <ul className="space-y-2">
          {plan.problems.map((problem) => (
            <li key={problem.code}>
              {problem.blocking ? (
                <Notice tone="destructive">{problemText(problem)}</Notice>
              ) : (
                // A notice (MEMBERSHIPS_OUT_OF_DATE): it does not stop the
                // activation, so it is not announced as an alert.
                <Notice tone="warning" role={null}>
                  {problemText(problem)}
                </Notice>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      <section aria-labelledby="activation-moves">
        <h3 id="activation-moves" className="mb-1 text-sm font-semibold">
          {t("movesTitle")}
        </h3>
        {plan.moves.length === 0 ? (
          <p className="text-muted-foreground">{t("noMoves")}</p>
        ) : (
          <ul className="grid gap-1 sm:grid-cols-2">
            {plan.moves.map((move) => (
              <li key={`${move.fromGroupId}>${move.toGroupId}`}>
                <div className="flex items-center gap-2">
                  <span className="font-medium">{move.fromGroupName}</span>
                  <ArrowRight className="size-3.5 text-muted-foreground" role="img" aria-label={t("becomes")} />
                  <span className="font-medium">{move.toGroupName}</span>
                  <span className="text-muted-foreground">{t("pupils", { count: move.count })}</span>
                </div>
                {/* An active year's moves are its stragglers, a few: named, so the
                    admin knows whom the move is about. A whole activation's are not. */}
                {plan.year.isActive ? (
                  <div className="text-muted-foreground">
                    {[...move.studentIds].sort(byName).map(nameOf).join(", ")}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {plan.graduates.count > 0 ? (
        <section aria-labelledby="activation-graduates">
          <h3 id="activation-graduates" className="text-sm font-semibold">
            {t("graduatesTitle", { count: plan.graduates.count })}
          </h3>
          <p className="text-muted-foreground">{t("graduatesHint")}</p>
          <Button
            variant="link"
            size="sm"
            className="h-auto px-0"
            aria-expanded={showGraduates}
            onClick={() => setShowGraduates((shown) => !shown)}
          >
            {showGraduates ? t("hideNames") : t("showNames")}
          </Button>
          {showGraduates ? (
            <ul className="mt-1 columns-2 text-muted-foreground">
              {[...plan.graduates.studentIds].sort(byName).map((id) => (
                <li key={id}>{nameOf(id)}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {plan.unplaced.count > 0 ? (
        <section aria-labelledby="activation-unplaced">
          <h3 id="activation-unplaced" className="text-sm font-semibold">
            {t("unplacedTitle", { count: plan.unplaced.count })}
          </h3>
          <p className="text-muted-foreground">{t("unplacedHint")}</p>
          <ul className="mt-1 space-y-0.5">
            {[...plan.unplaced.pupils]
              .sort((a, b) => byName(a.studentId, b.studentId))
              .map((pupil) => (
                <li key={pupil.studentId}>
                  <span className="font-medium">{nameOf(pupil.studentId)}</span>{" "}
                  <span className="text-muted-foreground">
                    — {t(`unplacedReason.${pupil.reason}`, { group: groupName(pupil.fromGroupId) })}
                  </span>
                </li>
              ))}
          </ul>
        </section>
      ) : null}

      {plan.plannedChanges && plan.plannedChanges.classChanges > 0 ? (
        <Notice tone="warning" role={null}>
          {t("plannedClassChanges", { count: plan.plannedChanges.classChanges })}
        </Notice>
      ) : null}
      {plan.plannedChanges && plan.plannedChanges.ends > 0 ? (
        <p className="text-muted-foreground">{t("plannedEnds", { count: plan.plannedChanges.ends })}</p>
      ) : null}

      <p className="text-xs text-muted-foreground">
        {t("untouched", {
          already: plan.alreadyInYear,
          later: plan.inLaterYear,
          other: plan.otherOrNone,
          inactive: plan.inactiveUntouched,
        })}
      </p>
    </div>
  );
}
