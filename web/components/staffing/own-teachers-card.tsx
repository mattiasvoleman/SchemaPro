"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { OwnTeachers } from "@/components/schedule/own-teachers";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { askWeekCheck, type WeekCheckOutcome } from "@/lib/week-check";

/*
 * "Var behövs en egen lärare?" on Tjänstefördelningen (omgång 20, T1): the list Kontrollera veckan shows under each tight year, beside the posts it is about. It asks the
 * same check (POST /optimization/week-check) only when somebody presses the button. The card is marked with the areas the check takes (data-writes), so a profile
 * without them does not see it. Loaded with React.lazy by the page, as the other cards below the fold are.
 */
export function OwnTeachersCard({ academicYearId }: { academicYearId: string }) {
  const t = useTranslations("ownTeachers");
  const tCheck = useTranslations("weekCheck");
  const [outcome, setOutcome] = useState<WeekCheckOutcome | null>(null);
  const [pending, setPending] = useState(false);

  const ask = async () => {
    setPending(true);
    try {
      setOutcome(await askWeekCheck(academicYearId));
    } finally {
      setPending(false);
    }
  };

  return (
    // The whole card, not the button alone: a heading with nothing to press would say less than nothing to a profile the check refuses.
    <div data-writes="SCHEMALAGGNING DRIFT">
      <SectionCard id="own-teachers" title={t("title")} description={t("hint")} aria-busy={pending}>
        <div className="space-y-3">
          {/* aria-disabled, not disabled: a button that becomes disabled under the keyboard loses focus to the page. */}
          <Button
            variant="outline"
            aria-disabled={pending || undefined}
            onClick={() => {
              if (!pending) void ask();
            }}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          >
            {t("button")}
          </Button>
          {pending ? <Skeleton className="h-16 w-full" /> : outcome ? <Answer outcome={outcome} tCheck={tCheck} /> : null}
        </div>
      </SectionCard>
    </div>
  );
}

function Answer({ outcome, tCheck }: { outcome: WeekCheckOutcome; tCheck: ReturnType<typeof useTranslations> }) {
  const t = useTranslations("ownTeachers");
  if (outcome.kind !== "result") {
    return (
      <Notice role="status">
        {outcome.kind === "refused" ? t("refused") : outcome.reason === "ENGINE_OLDER" ? tCheck("unavailableOlder") : tCheck("unavailable")}
      </Notice>
    );
  }
  const { years, skipped, verdict } = outcome.result;
  // "No tight year" only for a week that was counted to the end and not refused: an unfinished count, or a week refused before it, must not read as one.
  const cut = skipped.includes("WEEK_LOAD_DEADLINE");
  // The status roles are on the short lines alone: a list of hundreds of links inside a live region would be read out whole.
  return (
    <div className="space-y-2">
      {years.length === 0 ? (
        <p className="text-sm" role="status">{verdict === "IMPOSSIBLE" ? t("refused") : cut ? tCheck("okCutBody") : t("noTightYear")}</p>
      ) : null}
      {years.map((year) => {
        const grades = year.year === null ? "any" : String(year.year);
        return (
          <div key={year.year ?? "any"}>
            <p className="text-sm" role="status">{t("year", { grades, percent: year.percent })}</p>
            {/* No field is an API or engine from before T1: nothing is known, so nothing is said. */}
            {year.ownTeacher?.teachers.length ? (
              <OwnTeachers year={year.year} ownTeacher={year.ownTeacher} academicYearId={outcome.academicYearId ?? undefined} />
            ) : year.ownTeacher ? (
              <p className="text-sm text-muted-foreground" role="status">{t("noneShared")}</p>
            ) : (
              <p className="text-sm text-muted-foreground" role="status">{t("notYet")}</p>
            )}
          </div>
        );
      })}
      {cut && years.length > 0 ? <p className="text-sm text-muted-foreground">{tCheck("atLeast")}</p> : null}
    </div>
  );
}
