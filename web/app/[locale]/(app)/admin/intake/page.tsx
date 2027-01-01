"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { GRADE_GAPS, PUPIL_GAPS, ownerOf, type IntakeArea, type IntakeGap, type IntakeLevel, type IntakeView } from "@/lib/intake";
import { useGapPupils, useIntake } from "@/lib/intake-queries";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/ui/load-error";
import { ApiError } from "@/lib/api";
import { Notice } from "@/components/ui/notice";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Vad kom in: what the school's base data holds and what is missing from it, counted against what Generera and the steps after it
 * ask for. The page READS and counts; it writes nothing, and every gap is a link to the page that owns it. Of the gaps about
 * single pupils it shows the number, and the names only when the reader asks for them.
 *
 * It never says that a week can be laid, or that the school is ready: a page with no gap is the absence of the gaps the gateway
 * counts (src/intake/intake.ts) and nothing more, and the first thing it says under a clean count is to run Kontrollera veckan.
 * The levels are said in words on every row as well as in the badge's colour: a gap that stops Generera, one that gives a worse
 * timetable, one only another step reads.
 *
 * A failed read says so and shows no figure: an empty list read as a school with no data would tell a school with hundreds of
 * classes that it had none.
 */

const BADGE: Record<IntakeLevel, NonNullable<BadgeProps["variant"]>> = {
  HARD: "destructive",
  SOFT: "warning",
  INFO: "secondary",
};

export default function IntakePage() {
  const t = useTranslations("intake");
  const tCommon = useTranslations("common");
  // The following läsår when it is chosen; the active one otherwise. The choice is the active read's, so it stays while the other loads.
  const [chosen, setChosen] = useState<string>();
  const current = useIntake();
  const other = useIntake(chosen);
  const intake = chosen === undefined ? current : other;
  const view = intake.data;
  const choices = current.data?.choices ?? [];
  const prepared = view?.year != null && !view.year.isActive;
  // A read that fails over figures already in hand leaves them standing (the query keeps its data), and "Inget som sidan räknar stoppar
  // Generera" must not be said over a school as it was a minute ago without saying so: the figures stay, and the page says they may be old.
  const refetchFailed = intake.isError && view !== undefined;
  // A year whose class lists cannot be counted yet (the year before it is not activated) is refused: the reason is said.
  const tYearErrors = useTranslations("years.errors");
  const notActivated = intake.error instanceof ApiError && intake.error.code === "ROLLOVER_NOT_ACTIVATED" ? intake.error.params : undefined;

  return (
    <Page width="wide">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      {choices.length > 1 ? (
        <div role="group" aria-label={t("yearChoice")} className="flex flex-wrap gap-2">
          {choices.map((choice) => {
            const selected = choice.isActive ? chosen === undefined : chosen === choice.id;
            return (
              <Button key={choice.id} size="sm" variant={selected ? "default" : "outline"} aria-pressed={selected} onClick={() => setChosen(choice.isActive ? undefined : choice.id)}>
                {choice.name}
              </Button>
            );
          })}
        </div>
      ) : null}

      {intake.isLoading ? (
        <div aria-busy="true" className="space-y-4">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : view === undefined ? (
        <LoadError
          title={t("loadFailed")}
          hint={notActivated ? tYearErrors("ROLLOVER_NOT_ACTIVATED", notActivated) : t("loadFailedHint")}
          headingLevel={2}
          action={
            <Button variant="outline" size="sm" onClick={() => void intake.refetch()}>
              {t("retry")}
            </Button>
          }
        />
      ) : (
        <>
          {refetchFailed ? <LoadError variant="inline" title={t("loadFailed")} hint={tCommon("refetchFailedHint")} /> : null}
          <Summary
            hard={view.hard}
            soft={view.soft}
            info={view.info}
            year={view.year === null ? null : t(prepared ? "yearPrepared" : "year", { name: view.year.name })}
          />
          <p className="max-w-3xl text-sm text-muted-foreground">{t(prepared ? "introPrepared" : "intro")}</p>
          {view.startingNextYear ? <p className="text-sm">{t("startingNext", { count: view.startingNextYear.count, year: view.startingNextYear.yearName })}</p> : null}
          {prepared && view.classSizes.length > 0 ? <ClassSizes classes={view.classSizes} /> : null}
          {/* Keyed by the year: a list of names opened for one year is not carried into the other. */}
          <div key={view.year?.id ?? ""} className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
            {view.areas.map((area) => (
              <AreaCard key={area.area} area={area} preparedId={prepared ? view.year!.id : undefined} />
            ))}
          </div>
        </>
      )}
    </Page>
  );
}

function ClassSizes({ classes }: { classes: IntakeView["classSizes"] }) {
  const t = useTranslations("intake");
  return (
    <SectionCard id="intake-class-sizes" title={t("classSizesTitle")}>
      <ul className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {classes.map((entry) => (
          <li key={entry.name} className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="font-medium">{entry.name}</span>
            <span className="text-muted-foreground">{t("classSize", { count: entry.pupils })}</span>
            {entry.isNew ? <Badge variant="secondary">{t("newClass")}</Badge> : null}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

function Summary({ hard, soft, info, year }: { hard: number; soft: number; info: number; year: string | null }) {
  const t = useTranslations("intake");
  const others = [soft > 0 ? t("summary.soft", { count: soft }) : null, info > 0 ? t("summary.info", { count: info }) : null].filter(
    (text): text is string => text !== null,
  );
  return (
    <Notice
      // The warning tone says something needs doing; neutral says nothing is known to stop the run, and not that it is ready.
      tone={hard > 0 ? "warning" : "neutral"}
      title={hard > 0 ? t("summary.hardTitle", { count: hard }) : t("summary.okTitle")}
      action={
        <Button asChild variant="outline" size="sm">
          <Link href="/admin/generate">
            {t("summary.generate")}
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      }
    >
      <p>{hard > 0 ? t("summary.hardBody") : t("summary.okBody")}</p>
      {year !== null || others.length > 0 ? <p className="mt-1">{[year, ...others].filter(Boolean).join(" · ")}</p> : null}
    </Notice>
  );
}

function AreaCard({ area, preparedId }: { area: IntakeArea; preparedId: string | undefined }) {
  const t = useTranslations("intake");
  const there = area.gaps.filter((gap) => gap.count > 0);
  // A count a newer gateway has and this build has no words for is left out of the line, never written as a key.
  const found = Object.entries(area.found)
    .filter(([key]) => t.has(`found.${key}`))
    .map(([key, count]) => t(`found.${key}`, { count }))
    .join(", ");
  const id = `intake-${area.area.toLowerCase().replace(/_/g, "-")}`;
  return (
    // An area a newer gateway has and this build has no words for is named by its code, as a gap is: never by the key.
    <SectionCard id={id} title={t.has(`areas.${area.area}`) ? t(`areas.${area.area}`) : area.area} description={area.waitsForYear ? undefined : `${t("foundHeading")}: ${found}`}>
      {area.waitsForYear ? (
        // Nothing is counted for a läsår that is not there, and "nothing is missing" would be said over an area that has not been looked at.
        <p className="text-sm text-muted-foreground">{t("waitsForYear")}</p>
      ) : there.length === 0 ? (
        <p className="text-sm">{t("nothingMissing")}</p>
      ) : (
        <ul className="space-y-3">
          {there.map((gap) => (
            <GapRow key={gap.code} gap={gap} preparedId={preparedId} />
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

/** `preparedId` is the shown year when it is not the active one. */
function GapRow({ gap, preparedId }: { gap: IntakeGap; preparedId: string | undefined }) {
  const t = useTranslations("intake");
  const tNav = useTranslations("nav");
  const owner = ownerOf(gap.code);
  const items = gap.items.map((item) => (GRADE_GAPS.has(gap.code) ? t("grade", { grade: item }) : item));
  if (gap.more > 0) items.push(t("more", { count: gap.more }));
  // A post with no teacher is a hard gap only when the school has chosen Vägra; its own hint then says so.
  // A gap a newer gateway has and this build has no words for is still a row: its code stands where its title would, so that
  // "Inget saknas" is never said over a gap the page cannot name.
  const known = t.has(`gaps.${gap.code}.title`);
  const hint = !known ? null : gap.code === "UNSTAFFED_POSTS" && gap.level === "HARD" ? t("gaps.UNSTAFFED_POSTS.hintHard") : t(`gaps.${gap.code}.hint`);
  return (
    <li className="space-y-1.5 border-t pt-3 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={BADGE[gap.level]}>{t(`levels.${gap.level}`)}</Badge>
        <span className="text-sm font-medium">{known ? t(`gaps.${gap.code}.title`, { count: gap.count }) : gap.code}</span>
      </div>
      {hint !== null ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
      {PUPIL_GAPS.has(gap.code) ? (
        <GapPupils gap={gap} title={known ? t(`gaps.${gap.code}.title`, { count: gap.count }) : gap.code} preparedId={preparedId} />
      ) : items.length === 0 ? null : (
        <p className="text-sm">{t("appliesTo", { items: items.join(", ") })}</p>
      )}
      {owner !== null ? (
        <Button asChild variant="ghost" size="sm">
          <Link href={owner.href}>
            {t("open", { page: tNav(owner.navKey) })}
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      ) : null}
    </li>
  );
}

/** The pupils of a gap, on a press: each with the class and a link to the pupil's own page, where it is mended. */
function GapPupils({ gap, title, preparedId }: { gap: IntakeGap; title: string; preparedId: string | undefined }) {
  const t = useTranslations("intake");
  const [open, setOpen] = useState(false);
  const pupils = useGapPupils(gap.code, preparedId, gap.count, open);
  const id = useId();
  // The pupil's page shows the halves and groups of the year the link comes from.
  const ofYear = preparedId === undefined ? "" : `&lasar=${preparedId}`;
  return (
    <div className="space-y-2">
      <Button
        variant="outline"
        size="sm"
        aria-expanded={open}
        aria-controls={id}
        aria-label={t(open ? "hidePupilsNamed" : "showPupilsNamed", { gap: title })}
        onClick={() => setOpen(!open)}
      >
        {t(open ? "hidePupils" : "showPupils")}
      </Button>
      <div id={id}>
        {!open ? null : pupils.data ? (
          <ul aria-label={t("pupilLinks")} className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2 [&>*]:min-w-0">
            {pupils.data.pupils.map((pupil) => (
              <li key={pupil.id} className="flex flex-wrap items-center gap-x-2">
                <Link href={`/admin/people/pupil?id=${pupil.id}${ofYear}`} className="inline-flex min-h-6 items-center underline underline-offset-2 [overflow-wrap:anywhere]">
                  {pupil.name}
                </Link>
                <span className="text-muted-foreground">{pupil.className}</span>
              </li>
            ))}
          </ul>
        ) : pupils.isError ? (
          <LoadError variant="inline" title={t("pupilsFailed")} />
        ) : (
          <Skeleton className="h-16 w-full" />
        )}
      </div>
    </div>
  );
}
