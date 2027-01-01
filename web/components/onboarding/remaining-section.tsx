"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { useAccess } from "@/components/onboarding/access";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/section-card";
import { SECTIONS, changedRows, rowKey, sectionOf, type PupilOnboarding, type RemainingRow } from "@/lib/pupil-onboarding";

export const REMAINING_ID = "ny-elev-kvar";

/** A row in words. A class divided into groups the pupil is in none of is said as it is, never as a fault. */
export function useRowText() {
  const t = useTranslations("pupilOnboarding");
  const locale = useLocale();
  return useCallback(
    (row: RemainingRow) => {
      const list = (names: string[]) => new Intl.ListFormat(locale, { type: "conjunction" }).format(names);
      switch (row.code) {
        case "NO_HALF":
        case "PARALLEL_GROUP":
          return t(`row.${row.code}`, { groups: list(row.groups) });
        case "GUARDIAN_NOT_INVITED":
          return t("row.GUARDIAN_NOT_INVITED", { name: row.name });
        case "CONSENT_NOT_ASKED":
          return t("row.CONSENT_NOT_ASKED", { title: row.title });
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
  const seen = useRef<{ id: string; rows: RemainingRow[] } | null>(null);

  useEffect(() => {
    const before = seen.current;
    seen.current = { id: data.pupil.id, rows: data.remaining };
    if (before === null || before.id !== data.pupil.id) return;
    const { gone, added } = changedRows(before.rows, data.remaining);
    if (gone.length === 0 && added.length === 0) return;
    setNews(
      [
        ...gone.map((row) => t("newsDone", { row: rowText(row) })),
        ...added.map((row) => t("newsAdded", { row: rowText(row) })),
        t("count", { count: data.remaining.length }),
      ].join(" "),
    );
  }, [data.pupil.id, data.remaining, t, rowText]);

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
                <span className="min-w-0 [overflow-wrap:anywhere]">{rowText(row)}</span>
                {!writes(row.area) ? (
                  <span className="text-muted-foreground">{t("doneBy", { writers: writersOf(row.area) })}</span>
                ) : section ? (
                  <Button variant="outline" size="sm" onClick={() => goTo(SECTIONS[section])} aria-label={t("goToFor", { row: rowText(row) })}>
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
