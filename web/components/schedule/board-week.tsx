"use client";

import { useId } from "react";
import { useLocale, useTranslations } from "next-intl";
import { WeekPicker } from "@/components/placements/week-picker";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { shortDay } from "@/lib/placement-week-note";
import { addDays, datesOfWeek, runsInWeek, weeksOfYear, type RunsWindow } from "@/lib/placement-weeks";

/*
 * VECKOR PÅ GRUNDSCHEMAT (E6-3): one week of the läsår, or a period of weeks, chosen with the picker Förlägg i veckan has, so that odd and even weeks are not drawn
 * beside each other. Fetched when the toolbar's Veckor button opens it, and with it the weeks' arithmetic: the page is given a choice that answers for itself (whether
 * a lesson runs in it, the dates over the days, the days the period holds), and does none of that arithmetic.
 *
 * A week alone is a way of looking: what is changed is the lesson's as ever, every week it runs. A period (Till och med) is a way of changing: a lesson (or a block card, E6-5) dragged while it
 * is shown is moved for those weeks only (split-save.ts).
 */

export interface WeekChoice {
  /** The year the weeks are of: a choice does not follow the reader to another year. */
  yearId: string;
  /** The Monday of the week shown, or of the period's first. */
  from: string;
  /** The Monday of the period's last week; null when one week is only looked at. */
  to: string | null;
  /** The Sunday that ends the period, which the judge of a drag is asked about; null with `to`. */
  until: string | null;
  /** Whether a lesson (or a meal) runs in what is shown: in the week, or in any week of the period. */
  runs: (lesson: Partial<RunsWindow> & { dayOfWeek: number }) => boolean;
  /** The dates over the days, of a week shown alone: a period has no one date for a Monday. */
  dates: Date[] | undefined;
}

export function weekChoiceOf(year: { id: string; startDate: string; endDate: string }, from: string, to: string | null): WeekChoice {
  const mondays = to === null ? [from] : weeksOfYear(year.startDate, year.endDate).map((week) => week.monday).filter((monday) => monday >= from && monday <= to);
  return {
    yearId: year.id,
    from,
    to,
    until: to === null ? null : addDays(to, 6),
    runs: (lesson) =>
      mondays.some((monday) => runsInWeek({ recurrence: lesson.recurrence ?? "ALL_WEEKS", startDate: lesson.startDate ?? null, endDate: lesson.endDate ?? null }, lesson.dayOfWeek, monday)),
    dates: to === null ? datesOfWeek(from) : undefined,
  };
}

export function BoardWeek({ year, value, onChange }: { year: { id: string; startDate: string; endDate: string }; value: WeekChoice | null; onChange: (choice: WeekChoice | null) => void }) {
  const t = useTranslations("timetable");
  const locale = useLocale();
  const id = useId();
  const weeks = weeksOfYear(year.startDate, year.endDate);
  const first = value === null ? undefined : weeks.find((week) => week.monday === value.from);
  const last = value?.to ? weeks.find((week) => week.monday === value.to) : undefined;
  return (
    <div id="board-week" className="space-y-2">
      <WeekPicker
        weeks={weeks}
        value={value?.from ?? null}
        onChange={(from) => onChange(from === null ? null : weekChoiceOf(year, from, null))}
        status={
          first && last
            ? t("periodShown", { from: first.week, to: last.week, start: shortDay(first.monday, locale), end: shortDay(last.friday, locale) })
            : undefined
        }
      />
      {value === null ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor={id} className="text-sm">
            {t("weekTo")}
          </Label>
          <NativeSelect id={id} value={value.to ?? ""} onChange={(event) => onChange(weekChoiceOf(year, value.from, event.target.value || null))} className="w-auto min-w-44 max-w-full">
            <option value="">{t("weekOnly")}</option>
            {weeks
              .filter((week) => week.monday >= value.from)
              .map((week) => (
                <option key={week.monday} value={week.monday}>
                  {t("weekOption", { week: week.week, date: shortDay(week.friday, locale) })}
                </option>
              ))}
          </NativeSelect>
          <p className="w-full text-xs text-muted-foreground">{t(value.to === null ? "weekEdits" : "periodEdits")}</p>
        </div>
      )}
    </div>
  );
}
