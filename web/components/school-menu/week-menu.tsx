"use client";

import { useLocale, useTranslations } from "next-intl";
import { SectionCard } from "@/components/ui/section-card";
import { shiftDate, weekdayOf } from "@/lib/family-schedule";
import { menuMissing, useSchoolMenu } from "@/lib/school-menu-queries";
import { toDateString } from "@/lib/utils";
import { DayMenu } from "./day-menu";

/**
 * The menu of the week a schedule shows, under it: the days the school has written, today marked. Nothing is drawn for a week
 * without a menu, and a read that fails is said, so that the week above is never taken with it.
 */
export function WeekMenu({ from }: { from: string }) {
  const t = useTranslations("schoolMenu");
  const tDays = useTranslations("days");
  const locale = useLocale();
  const menu = useSchoolMenu(from, shiftDate(from, 6));

  if (!menu.data) {
    return menu.isError && !menuMissing(menu.error) ? <p className="text-sm text-muted-foreground print:hidden">{t("loadFailed")}.</p> : null;
  }
  const days = menu.data.days ?? [];
  if (days.length === 0) return null;
  const today = toDateString(new Date());
  const inSentence = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
  return (
    <SectionCard id="school-menu" title={t("menu")} className="print:hidden">
      <ul className="space-y-3">
        {days.map((day) => {
          const marked = day.date === today ? ` (${t("today")})` : "";
          return (
            <li key={day.date}>
              <span aria-hidden className="block text-sm font-semibold">
                {tDays(String(weekdayOf(day.date)))}
                {marked}
              </span>
              <DayMenu day={`${inSentence.format(new Date(`${day.date}T00:00:00Z`))}${marked}`} text={day.text} />
            </li>
          );
        })}
      </ul>
    </SectionCard>
  );
}
