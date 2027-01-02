"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { apiErrorText } from "@/lib/api-error-text";
import { usePupilChanges, usePupilChangeWrites, type PupilChange } from "@/lib/pupil-change-queries";
import { formatDay } from "@/lib/staffing-day";
import { todayInSweden } from "./planned-change-notes";

/** What the gateway answers where the class a change names can no longer be moved into (pupil-changes.ts). */
const CLASS_OUT_OF_REACH: readonly string[] = ["PUPIL_CHANGE_CLASS_GONE", "PUPIL_CHANGE_CLASS_NOT_THIS_YEAR"];

/**
 * Kommande ändringar on a pupil's row (E3a): the waiting class change and end, with the day, and what a rule answered when the
 * day came. Gör nu makes the change today; Ta bort removes the plan. A new date or class is planned again from the form or
 * Avsluta, which replaces the waiting one. A class change into a class that is gone, or of another läsår than the active
 * one, is not made by Gör nu: it is planned again or removed.
 */
export function PupilChanges({
  studentId,
  name,
  writes,
  classesThisYear,
}: {
  studentId: string;
  name: string;
  writes: boolean;
  /** The active läsår's groups; null until they are read. */
  classesThisYear: ReadonlySet<string> | null;
}) {
  const t = useTranslations("pupilChanges");
  const tCodes = useTranslations("common.codes");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const { data, isLoading, isError } = usePupilChanges(studentId);
  const { remove, applyNow } = usePupilChangeWrites();
  const [confirming, setConfirming] = useState<PupilChange | null>(null);

  const said = (change: PupilChange) => {
    const date = formatDay(change.date, locale);
    if (change.kind === "END") return t("ends", { date });
    if (!change.studentGroup) return t("classGone", { date });
    // A start whose day has passed unmade is said as on the people list: the pupil should have started.
    if (change.kind === "START") return t(change.date < todayInSweden() ? "startOverdue" : "starts", { group: change.studentGroup.name, date });
    return t("moves", { group: change.studentGroup.name, date });
  };

  const outOfReach = (change: PupilChange) =>
    change.kind !== "END" &&
    (!change.studentGroup ||
      (change.refusedCode !== null && CLASS_OUT_OF_REACH.includes(change.refusedCode)) ||
      (classesThisYear !== null && !classesThisYear.has(change.studentGroup.id)));

  const run = async (change: PupilChange, write: typeof remove | typeof applyNow, done: string) => {
    try {
      await write.mutateAsync({ studentId, changeId: change.id });
      toast.success(done);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    } finally {
      setConfirming(null);
    }
  };

  return (
    <section aria-labelledby={`pupil-changes-${studentId}`} className="space-y-1 text-sm">
      <h3 id={`pupil-changes-${studentId}`} className="font-medium">
        {t("title")}
      </h3>
      {isLoading ? (
        <p className="text-muted-foreground" aria-busy="true">
          …
        </p>
      ) : isError ? (
        <p className="text-muted-foreground">{t("loadFailed")}</p>
      ) : !data || data.length === 0 ? (
        <p className="text-muted-foreground">{t("none")}</p>
      ) : (
        <ul className="space-y-1">
          {data.map((change) => (
            <li key={change.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>{said(change)}</span>
              {change.refusedCode ? (
                <span className="text-warning-strong">{t("refused", { reason: tCodes(change.refusedCode) })}</span>
              ) : null}
              {outOfReach(change) ? <span>{t("replan")}</span> : null}
              {writes ? (
                <>
                  {outOfReach(change) ? null : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={t("applyNamed", { what: said(change) })}
                      onClick={() => setConfirming(change)}
                      disabled={applyNow.isPending || remove.isPending}
                      data-writes="PERSONAL"
                    >
                      {t("apply")}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={t("removeNamed", { what: said(change) })}
                    onClick={() => void run(change, remove, t("removed"))}
                    disabled={applyNow.isPending || remove.isPending}
                    data-writes="PERSONAL"
                  >
                    {t("remove")}
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {confirming ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => (!open && !applyNow.isPending ? setConfirming(null) : undefined)}
          title={t("confirmTitle", { name })}
          description={confirming.kind === "END" ? t("confirmEnd", { name }) : t("confirmMove", { name, group: confirming.studentGroup?.name ?? "" })}
          confirmLabel={t("apply")}
          loading={applyNow.isPending}
          onConfirm={() => void run(confirming, applyNow, t("applied"))}
        />
      ) : null}
    </section>
  );
}
