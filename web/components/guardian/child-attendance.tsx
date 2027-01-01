"use client";

// One child's attendance for the guardian (/guardian/attendance): the läsår's
// months, newest first, each with what was marked. The gateway decides what may
// be read and which lessons are the child's; this draws its answer.
//
// NEVER A FIGURE WITHOUT ITS BASIS: a lesson nobody has reported is not a
// lesson the child was at, so no line says "no absence" without saying how many
// lessons are not reported, and a month the gateway gives no sum for gets none
// here.

import { useLocale, useTranslations } from "next-intl";
import { CalendarOff, EyeOff, UserCheck } from "lucide-react";
import { fullDate, hasAbsence, type AttendanceMonth } from "@/lib/guardian-attendance";
import { useChildAttendance } from "@/lib/guardian-attendance-queries";
import { AttendanceMonthCard } from "@/components/attendance/attendance-month";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";

/** What the month's figures rest on, in one or two sentences. */
function Basis({ month }: { month: AttendanceMonth }) {
  const t = useTranslations("childAttendance");
  const { lessons, unreported } = month;
  if (lessons === 0) return <p className="text-sm text-muted-foreground">{t("basis.nothingYet")}</p>;
  const share = unreported > 0 ? t("basis.unreported", { unreported, lessons }) : t("basis.allReported", { lessons });
  return (
    <p className="text-sm text-muted-foreground">
      {hasAbsence(month) ? share : `${t("basis.noAbsence")} ${share}`}
      {month.sums === null ? ` ${t("basis.noSum")}` : ""}
    </p>
  );
}

export function ChildAttendance({ child }: { child: { id: string; name: string } }) {
  const t = useTranslations("childAttendance");
  const locale = useLocale();
  const query = useChildAttendance(child.id);
  const view = query.data;
  const name = child.name;

  if (query.isLoading) {
    return (
      <div aria-busy="true">
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }
  // A failed ask shows the failure and nothing kept from before: the school may have stopped showing it, or the child come of age.
  if (query.isError || !view) {
    return (
      <LoadError
        title={t("loadFailed")}
        hint={t("loadFailedHint")}
        headingLevel={2}
        action={
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            {t("retry")}
          </Button>
        }
      />
    );
  }
  if (view.state === "NOT_SHARED") {
    return <EmptyState icon={EyeOff} headingLevel={2} title={t("notShared.title")} description={t("notShared.body", { name })} />;
  }
  if (view.state === "OF_AGE") {
    return <EmptyState icon={UserCheck} headingLevel={2} title={t("ofAge.title", { name })} description={t("ofAge.body")} />;
  }
  if (view.from === null || view.to === null) {
    return <EmptyState icon={CalendarOff} headingLevel={2} title={t("noYear.title")} description={t("noYear.body")} />;
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1 break-words text-sm">
        <p className="font-medium">{t("year", { year: view.yearName ?? "", from: fullDate(locale, view.from), to: fullDate(locale, view.to) })}</p>
        {view.cutByRetention ? <p className="text-muted-foreground">{t("retention", { date: fullDate(locale, view.from) })}</p> : null}
        <p className="text-muted-foreground">{t("knownNote")}</p>
        <p className="text-muted-foreground">{t("lateNote")}</p>
        <p className="text-muted-foreground">{t("wrongNote")}</p>
      </div>
      {view.months.length === 0 ? (
        <EmptyState icon={CalendarOff} headingLevel={2} title={t("empty.title")} description={t("empty.body", { name })} />
      ) : (
        view.months.map((month, index) => (
          <AttendanceMonthCard key={month.month} month={month} open={index === 0} basis={<Basis month={month} />} />
        ))
      )}
    </div>
  );
}
