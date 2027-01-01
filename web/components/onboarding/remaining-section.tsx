"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { useAccess } from "@/components/onboarding/access";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/section-card";
import { SECTIONS, changedRows, rowKey, sectionOf, type PupilOnboarding, type RemainingRow } from "@/lib/pupil-onboarding";

export const REMAINING_ID = "ny-elev-kvar";

/**
 * A row in words. A class divided into groups the pupil is in none of is said as it is, never as a fault. `year` is the
 * name of the läsår the halves and groups are of when it is not the active one, and is said in those rows.
 */
export function useRowText() {
  const t = useTranslations("pupilOnboarding");
  const locale = useLocale();
  return useCallback(
    (row: RemainingRow, year: string | null) => {
      const list = (names: string[]) => new Intl.ListFormat(locale, { type: "conjunction" }).format(names);
      const ofYear = (text: string) => (year === null ? text : t("rowOfYear", { year, row: text }));
      switch (row.code) {
        case "NO_HALF":
        case "PARALLEL_GROUP":
          return ofYear(t(`row.${row.code}`, { groups: list(row.groups) }));
        case "NO_GUARDIAN":
          return row.ended ? t("guardiansLeft") : t("row.NO_GUARDIAN");
        case "GUARDIAN_NOT_INVITED":
          return t("row.GUARDIAN_NOT_INVITED", { name: row.name });
        case "CONSENT_NOT_ASKED":
        case "CONSENT_NOT_RECORDED":
          return t(`row.${row.code}`, { title: row.title });
        default:
          return t(`row.${row.code}`);
      }
    },
    [t, locale],
  );
}

/**
 * Kvar att göra: what the gateway says is left, each row with the way to where it is done, or with who does it. What went
 * and what came since the last read is said in a live region, after a save here and after somebody else's, which the page
 * hears of when it is looked at again.
 */
export function RemainingSection({ data }: { data: PupilOnboarding }) {
  const t = useTranslations("pupilOnboarding");
  const rowText = useRowText();
  const { writes, writersOf } = useAccess();
  const [news, setNews] = useState("");
  const seen = useRef<{ of: string; rows: RemainingRow[] } | null>(null);
  const year = data.year && !data.year.isActive ? data.year.name : null;
  // Rows of two läsår are not compared: a switch of year has done nothing and added nothing.
  const of = `${data.pupil.id}/${data.year?.id ?? ""}`;

  useEffect(() => {
    const before = seen.current;
    seen.current = { of, rows: data.remaining };
    if (before === null) return;
    if (before.of !== of) {
      setNews("");
      return;
    }
    const { gone, added } = changedRows(before.rows, data.remaining);
    if (gone.length === 0 && added.length === 0) return;
    setNews(
      [
        ...gone.map((row) => t("newsDone", { row: rowText(row, year) })),
        ...added.map((row) => t("newsAdded", { row: rowText(row, year) })),
        t("count", { count: data.remaining.length }),
      ].join(" "),
    );
  }, [of, year, data.remaining, t, rowText]);

  const goTo = (id: string) => {
    const section = document.getElementById(id);
    section?.scrollIntoView({ block: "start" });
    section?.focus({ preventScroll: true });
  };

  return (
    <SectionCard
      id={REMAINING_ID}
      tabIndex={-1}
      title={t("remainingTitle")}
      description={data.remaining.length > 0 ? t("count", { count: data.remaining.length }) : undefined}
    >
      <p role="status" className="sr-only">
        {news}
      </p>
      {data.remaining.length === 0 ? (
        <p className="text-sm">{t("nothingLeft", { name: data.pupil.firstName })}</p>
      ) : (
        <ul className="divide-y text-sm">
          {data.remaining.map((row) => {
            const section = sectionOf(row);
            return (
              <li key={rowKey(row)} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">{rowText(row, year)}</span>
                {!writes(row.area) ? (
                  <span className="text-muted-foreground">{t("doneBy", { writers: writersOf(row.area) })}</span>
                ) : section ? (
                  <Button variant="outline" size="sm" onClick={() => goTo(SECTIONS[section])} aria-label={t("goToFor", { row: rowText(row, year) })}>
                    {t("goTo")}
                  </Button>
                ) : (
                  <Button asChild variant="outline" size="sm">
                    <Link href="/admin/checklists">{t("openChecklists")}</Link>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}
