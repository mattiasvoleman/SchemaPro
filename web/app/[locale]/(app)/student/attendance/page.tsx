"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CalendarOff, ClipboardCheck } from "lucide-react";
import { AttendanceMonthCard } from "@/components/attendance/attendance-month";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { KpiStrip, KpiTile } from "@/components/ui/kpi";
import { LoadError } from "@/components/ui/load-error";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { fullDate } from "@/lib/guardian-attendance";
import { attendedIn, useOwnAttendanceYear, type OwnAttendanceYear } from "@/lib/own-attendance";
import { formatRetentionDay } from "@/lib/retention-types";

/**
 * /student/attendance: the signed-in pupil's own attendance, a läsår at a time.
 *
 * NEVER A FIGURE WITHOUT ITS BASIS: the answer holds the lessons somebody has
 * marked the pupil on. One nobody has marked is neither presence nor absence,
 * and how many those are is not in it, so the page says what it counts.
 */
export default function StudentAttendancePage() {
  const t = useTranslations("studentAttendance");
  const [yearId, setYearId] = useState<string | null>(null);
  const { data, error, isLoading, refetch } = useOwnAttendanceYear(yearId);
  // The läsår to choose between stay on the page while another is fetched, and when it could not be.
  const [years, setYears] = useState<OwnAttendanceYear["years"]>([]);
  if (data && data.years !== years) setYears(data.years);
  const shownId = data?.year?.id ?? yearId;
  const retry = () => {
    // The läsår chosen is no longer there to ask for: today's is.
    if (yearId !== null && error instanceof ApiError && error.status === 404) setYearId(null);
    else void refetch();
  };

  return (
    <Page width="narrow">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      {years.length > 1 ? (
        <div className="flex flex-wrap gap-1" role="group" aria-label={t("yearLabel")}>
          {years.map((year) => (
            <Button
              key={year.id}
              size="sm"
              className="h-auto min-h-8 max-w-full whitespace-normal py-1"
              variant={year.id === shownId ? "secondary" : "ghost"}
              aria-pressed={year.id === shownId}
              onClick={() => {
                // The one on screen is already asked for; today's is asked for without an id, so its id would be another question.
                if (year.id !== shownId) setYearId(year.id);
              }}
            >
              {year.name}
            </Button>
          ))}
        </div>
      ) : null}
      {isLoading ? (
        <div aria-busy="true">
          <Skeleton className="h-64 w-full" />
        </div>
      ) : !data ? (
        <LoadError
          title={t("loadFailed")}
          hint={t("loadFailedHint")}
          headingLevel={2}
          action={
            <Button variant="outline" size="sm" onClick={retry}>
              {t("retry")}
            </Button>
          }
        />
      ) : (
        <>
          {/* What was read before stands: it is the pupil's own, and only as old as it was a moment ago. */}
          {error ? <Notice tone="warning">{t("refreshFailed")}</Notice> : null}
          <YearOfAttendance view={data} />
        </>
      )}
    </Page>
  );
}

function YearOfAttendance({ view }: { view: OwnAttendanceYear }) {
  const t = useTranslations("studentAttendance");
  const tPurged = useTranslations("retentionNotice");
  const locale = useLocale();
  // How far the school has purged, from the same answer as the marks: an empty
  // läsår, or a rate over what is left of one, says why.
  const purged = view.purgedBefore ? (
    <Notice tone="neutral">{tPurged("ATTENDANCE", { date: formatRetentionDay(view.purgedBefore, locale) })}</Notice>
  ) : null;

  if (view.year === null) {
    return (
      <>
        {purged}
        <EmptyState icon={CalendarOff} title={t("noYearTitle")} description={t("noYear")} headingLevel={2} />
      </>
    );
  }

  const percent = new Intl.NumberFormat(locale === "en" ? "en-GB" : "sv-SE", { style: "percent", maximumFractionDigits: 0 });
  return (
    <>
      <p className="break-words text-sm font-medium">
        {t("year", { year: view.year.name, from: fullDate(locale, view.year.from), to: fullDate(locale, view.year.to) })}
      </p>
      {purged}
      {view.marked === 0 ? (
        <EmptyState icon={ClipboardCheck} title={t("emptyTitle")} description={t("empty")} headingLevel={2} />
      ) : (
        <>
          <KpiStrip columns={3}>
            <KpiTile
              label={t("rate")}
              value={percent.format(view.attended / view.marked)}
              fallback={t("rateNone")}
              detail={t("rateDetail", { present: view.attended, counted: view.marked })}
            />
          </KpiStrip>
          <div className="space-y-1 break-words text-sm text-muted-foreground">
            <p>{t("recordedNote")}</p>
            <p>{t("lateNote")}</p>
            <p>{t("wrongNote")}</p>
          </div>
          {view.months.map((month, index) => (
            <AttendanceMonthCard
              key={month.month}
              month={month}
              open={index === 0}
              basis={
                <p className="text-sm text-muted-foreground">{t("month", { attended: attendedIn(month), lessons: month.lessons })}</p>
              }
            />
          ))}
        </>
      )}
    </>
  );
}
