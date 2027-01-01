"use client";

import { useLocale, useTranslations } from "next-intl";
import { Notice } from "@/components/ui/notice";
import type { PupilChange } from "@/lib/pupil-change-queries";
import { formatDay } from "@/lib/staffing-day";

/*
 * What the dialogs that change a pupil's class or end their time at school say about the pupil's planned changes (E3a):
 * whether the change is made now or on a day, and which planned changes it takes away.
 */

export type When = "now" | "date";

/** Today's date in Sweden, as yyyy-mm-dd. */
export const todayInSweden = (): string => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });

/** The day after today in Sweden, the soonest a class change or a first day can be planned for. */
export const tomorrow = (): string => new Date(Date.parse(`${todayInSweden()}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** A typed day a plan cannot take: before tomorrow, or after the läsår's last day. The calendar offers none such; typing does. */
export const dayIsOutside = (day: string, lastDay: string | undefined): boolean => day !== "" && (day < tomorrow() || (lastDay !== undefined && day > lastDay));

/**
 * Direkt or Ett datum. An empty day never stands for now: the choice does. `dateRefused` says why a day cannot be chosen
 * with what else is chosen, and the day's radio is off while it does.
 */
export function WhenChoice({ id, value, onChange, dateRefused }: { id: string; value: When; onChange: (when: When) => void; dateRefused?: string }) {
  const t = useTranslations("pupilChanges");
  return (
    <fieldset className="space-y-1" aria-describedby={dateRefused ? `${id}-when-refused` : undefined}>
      <legend className="text-sm font-medium">{t("when")}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {(["now", "date"] as const).map((when) => (
          <label key={when} className="flex min-h-6 items-center gap-2 text-sm">
            <input
              type="radio"
              name={`${id}-when`}
              className="size-4"
              checked={value === when}
              disabled={when === "date" && dateRefused !== undefined}
              onChange={() => onChange(when)}
            />
            {t(when === "now" ? "now" : "onDate")}
          </label>
        ))}
      </div>
      {dateRefused ? (
        <p id={`${id}-when-refused`} className="text-sm text-muted-foreground">
          {dateRefused}
        </p>
      ) : null}
    </fieldset>
  );
}

/**
 * The waiting changes a class change takes away, by the database's rule (pupil_changes_follow_users, 20270509090000): the
 * last day stays; a start goes with any class the pupil is given; a move goes when the pupil moves to a class of the plan's
 * läsår, or out of a class of the active one. A change made by hand on its day is done, not taken away.
 */
export function removedByClassChange(
  changes: readonly PupilChange[],
  { from, to, groups, activeYearId, today }: { from: string | null; to: string | null; groups: readonly { id: string; academicYearId: string }[]; activeYearId: string | null; today: string },
): PupilChange[] {
  if (from === to) return [];
  const yearOf = (id: string) => groups.find((group) => group.id === id)?.academicYearId;
  return changes.filter((change) => {
    if (change.kind === "END") return false;
    if (to === null) return from !== null && yearOf(from) === activeYearId;
    if (change.studentGroup?.id === to && change.date <= today && !change.refusedCode) return false;
    if (change.kind === "START") return true;
    const planned = change.studentGroup ? yearOf(change.studentGroup.id) : undefined;
    const target = yearOf(to);
    return !(planned && target && planned !== target);
  });
}

/**
 * "Det planerade bytet till 7B den 15 mars tas bort.", one sentence for each change that goes. `unknown`: what waits could not
 * be read, which is said instead of nothing.
 */
export function RemovedPlans({ changes, unknown = false }: { changes: readonly PupilChange[]; unknown?: boolean }) {
  const t = useTranslations("pupilChanges");
  const locale = useLocale();
  if (unknown) return <Notice tone="warning">{t("willRemoveUnknown")}</Notice>;
  if (changes.length === 0) return null;
  const said = (change: PupilChange) => {
    const date = formatDay(change.date, locale);
    if (change.kind === "END") return t("willRemoveEnd", { date });
    if (!change.studentGroup) return t("willRemoveGone", { date });
    return t(change.kind === "START" ? "willRemoveStart" : "willRemoveMove", { group: change.studentGroup.name, date });
  };
  return (
    <Notice tone="warning">
      {changes.map((change) => (
        <p key={change.id}>{said(change)}</p>
      ))}
    </Notice>
  );
}
