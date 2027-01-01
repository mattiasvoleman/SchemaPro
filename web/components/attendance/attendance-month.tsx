"use client";

// One month of a pupil's attendance, as the guardian's page and the pupil's own
// show it: the sums, what they rest on, and the days with something marked.
// Every mark is a word, never a colour alone.

import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  dayName,
  monthInText,
  monthName,
  type AttendanceLesson,
  type AttendanceMark,
  type AttendanceMonth,
  type AttendanceSums,
} from "@/lib/guardian-attendance";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { SectionCard } from "@/components/ui/section-card";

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

/** A month of attendance. `basis` says what its figures rest on: it is not the same for a guardian and a pupil. */
export function AttendanceMonthCard({ month, open, basis }: { month: AttendanceMonth; open: boolean; basis: ReactNode }) {
  const t = useTranslations("childAttendance");
  const locale = useLocale();
  const name = monthName(locale, month.month);
  return (
    <SectionCard id={`attendance-${month.month}`} title={name}>
      {month.sums ? <Sums sums={month.sums} /> : null}
      {basis}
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
