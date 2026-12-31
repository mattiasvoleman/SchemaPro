"use client";

// One child's attendance for the guardian (/guardian/attendance): the läsår's
// months, newest first, each with what was marked. The gateway decides what may
// be read and which lessons are the child's; this draws its answer.
//
// NEVER A FIGURE WITHOUT ITS BASIS: a lesson nobody has reported is not a
// lesson the child was at, so no line says "no absence" without saying how many
// lessons are not reported, and a month the gateway gives no sum for gets none
// here. Every mark is a word, never a colour alone.

import { useLocale, useTranslations } from "next-intl";
import { CalendarOff, EyeOff, UserCheck } from "lucide-react";
import {
  dayName,
  fullDate,
  hasAbsence,
  monthInText,
  monthName,
  type AttendanceLesson,
  type AttendanceMark,
  type AttendanceMonth,
  type AttendanceSums,
} from "@/lib/guardian-attendance";
import { useChildAttendance } from "@/lib/guardian-attendance-queries";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/ui/load-error";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";

const MARK_VARIANT: Record<AttendanceMark, BadgeProps["variant"]> = {
  ABSENT: "warning",
  EXCUSED: "outline",
  LATE: "outline",
  NOT_REPORTED: "outline",
  NOT_REPORTED_YET: "outline",
};

function Sums({ sums }: { sums: AttendanceSums }) {
  const t = useTranslations("childAttendance");
  const figures: Array<[string, string]> = [
    [t("sums.excused"), t("sums.minutes", { minutes: sums.excusedMinutes })],
    [t("sums.unexcused"), t("sums.minutes", { minutes: sums.unexcusedMinutes })],
    [t("sums.late"), String(sums.lateCount)],
  ];
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
      {figures.map(([label, value]) => (
        <div key={label} className="flex flex-wrap items-baseline gap-x-1.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function LessonRow({ lesson }: { lesson: AttendanceLesson }) {
  const t = useTranslations("childAttendance");
  return (
    <li className="flex flex-wrap gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm">
      {/* A column while the row has room for one. At double text size on a phone the column is wider than the row, so the row bounds it and the time breaks after the dash. */}
      <span className="min-w-[min(6rem,100%)] max-w-full tabular-nums text-muted-foreground">
        {lesson.start}–<wbr />
        {lesson.end}
      </span>
      <span className="min-w-0 flex-1 basis-32 [overflow-wrap:anywhere]">{lesson.subject}</span>
      <span className="flex flex-wrap items-center gap-1.5">
        <Badge variant={MARK_VARIANT[lesson.mark]}>{t(`mark.${lesson.mark}`)}</Badge>
        {lesson.cover ? <Badge variant="outline">{t(`cover.${lesson.cover}`)}</Badge> : null}
      </span>
    </li>
  );
}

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

function MonthCard({ month, open }: { month: AttendanceMonth; open: boolean }) {
  const t = useTranslations("childAttendance");
  const locale = useLocale();
  const name = monthName(locale, month.month);
  return (
    <SectionCard id={`attendance-${month.month}`} title={name}>
      {month.sums ? <Sums sums={month.sums} /> : null}
      <Basis month={month} />
      {month.days.length > 0 ? (
        <details open={open} className="group">
          <summary className="cursor-pointer text-sm font-medium">{t("lessons", { month: monthInText(locale, month.month) })}</summary>
          <div className="mt-2 space-y-3">
            {month.days.map((day) => (
              <section key={day.date} aria-label={dayName(locale, day.date)} className="space-y-1.5">
                <h3 className="text-sm font-semibold">{dayName(locale, day.date)}</h3>
                {day.sums && (day.sums.excusedMinutes > 0 || day.sums.unexcusedMinutes > 0) ? (
                  <p className="text-xs text-muted-foreground">
                    {t("daySums", { excused: day.sums.excusedMinutes, unexcused: day.sums.unexcusedMinutes })}
                  </p>
                ) : null}
                <ul className="space-y-1.5">
                  {day.lessons.map((lesson, index) => (
                    <LessonRow key={`${lesson.start}-${lesson.subject}-${index}`} lesson={lesson} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </details>
      ) : null}
    </SectionCard>
  );
}

export function ChildAttendance({ child }: { child: { id: string; firstName: string } }) {
  const t = useTranslations("childAttendance");
  const locale = useLocale();
  const query = useChildAttendance(child.id);
  const view = query.data;
  const name = child.firstName;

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
        view.months.map((month, index) => <MonthCard key={month.month} month={month} open={index === 0} />)
      )}
    </div>
  );
}
