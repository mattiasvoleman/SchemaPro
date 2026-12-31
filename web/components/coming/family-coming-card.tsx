"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { longerRange, mayShowMore, weeksOf, type FamilyComingItem } from "@/lib/coming";
import { useFamilyComing } from "@/lib/family-coming-queries";
import { shiftDay } from "@/lib/lesson-log";
import { subjectColor } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";

/*
 * KOMMANDE for a pupil and a guardian: the tests, hand-ins, dated homework and booked exams ahead, by week. The nearest few stand open and the rest behind "Visa alla", so that
 * the card does not push a guardian's absence report far down the page. No teacher, group or writer is named.
 *
 * A guardian is shown nothing of a pupil of age: such a child is not offered, only named in a line that says why (and nothing is asked of the gateway for them, which would
 * answer `ofAge` and no rows anyway: that answer is said the same way, for a child who came of age after the list of children was read).
 *
 * Loaded with lazy() by /student and /guardian, inside the core tier's budget, like the cards beside it: a chunk that does not arrive renders nothing.
 *
 * At 320 px with twice the text size a line holds about eight characters (e2e/narrow.smoke.spec.ts measures /guardian so): any word here may break, and a button's label may wrap.
 */

/** How many stand open before "Visa alla". */
const OPEN = 5;

const WRAPS = "h-auto min-h-8 max-w-full whitespace-normal py-1";

export interface ComingChild {
  id: string;
  firstName: string;
}

export function FamilyComingCard({ childList, ofAgeNames = [] }: { childList: ComingChild[]; ofAgeNames?: string[] }) {
  const t = useTranslations("coming");
  const tCommon = useTranslations("common");
  const [childId, setChildId] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  // null: the gateway's own range. Kept with the child it was asked for, so that another child's list starts at the default.
  const [range, setRange] = useState<{ childId: string; from: string; to: string } | null>(null);
  const selected = childList.find((child) => child.id === childId) ?? childList[0] ?? null;
  const asked = range && range.childId === selected?.id ? { from: range.from, to: range.to } : null;
  const { data, isError, isFetching, refetch } = useFamilyComing(selected?.id ?? null, asked);

  if (!selected && ofAgeNames.length === 0) return null;

  // Only an answer for the child on screen: while another child's list loads, the previous child's must not stand under this child's name.
  const shown = selected && data && data.student.id === selected.id ? data : null;
  const notShown = shown?.ofAge ? [...ofAgeNames, selected!.firstName] : ofAgeNames;
  const items = shown && !shown.ofAge ? shown.items : [];
  const open = all ? items : items.slice(0, OPEN);
  const hidden = items.length - open.length;
  const showMore =
    shown && !shown.ofAge && hidden === 0 && mayShowMore(shown)
      ? () => {
          setRange({ childId: shown.student.id, ...longerRange(shown) });
          setAll(true);
        }
      : null;

  return (
    <SectionCard id="family-coming" className="hyphens-auto [overflow-wrap:anywhere]" title={t("title")} description={t("family.description")}>
      {childList.length > 1 ? (
        <div className="flex flex-wrap gap-1" role="group" aria-label={t("family.childLabel")}>
          {childList.map((child) => (
            <Button
              key={child.id}
              size="sm"
              className={WRAPS}
              variant={child.id === selected?.id ? "secondary" : "ghost"}
              aria-pressed={child.id === selected?.id}
              onClick={() => {
                setChildId(child.id);
                setAll(false);
              }}
            >
              {child.firstName}
            </Button>
          ))}
        </div>
      ) : null}

      {notShown.length > 0 ? (
        <p className="text-sm text-muted-foreground">{t("family.ofAge", { count: notShown.length, names: notShown.join(", ") })}</p>
      ) : null}

      {!selected || shown?.ofAge ? null : isError ? (
        // With a way on: a failed "show more" would otherwise take the list away for as long as the page is open.
        <Notice
          tone="destructive"
          action={
            <Button variant="outline" size="sm" className={WRAPS} onClick={() => void refetch()}>
              {tCommon("retry")}
            </Button>
          }
        >
          {t("family.loadFailed")}
        </Notice>
      ) : !shown ? (
        <div aria-busy="true">
          <Skeleton className="h-16 w-full" />
          <span className="sr-only">{t("family.loading")}</span>
        </div>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("family.empty")}</p>
      ) : (
        <Weeks items={open} />
      )}

      {shown && !shown.ofAge && !isError ? (
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          {items.length > OPEN ? (
            // One button for both ways, so that the focus stays on it.
            <Button variant="outline" size="sm" className={WRAPS} aria-expanded={all} onClick={() => setAll((was) => !was)}>
              {all ? t("family.showFewer") : t("family.showAll", { count: items.length })}
            </Button>
          ) : null}
          {hidden === 0 ? <ShownRange from={shown.from} to={shown.to} /> : null}
          {showMore ? (
            <Button variant="outline" size="sm" className={WRAPS} onClick={showMore} disabled={isFetching}>
              {t("showMore")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </SectionCard>
  );
}

function useDays() {
  const locale = useLocale();
  const tag = locale === "en" ? "en-GB" : "sv-SE";
  const at = (date: string) => new Date(`${date}T12:00:00Z`);
  const day = new Intl.DateTimeFormat(tag, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const short = new Intl.DateTimeFormat(tag, { day: "numeric", month: "short", timeZone: "UTC" });
  return {
    day: (date: string) => day.format(at(date)),
    span: (from: string, to: string) => short.formatRange(at(from), at(to)),
  };
}

function ShownRange({ from, to }: { from: string; to: string }) {
  const t = useTranslations("coming");
  const days = useDays();
  return <span>{t("shown", { range: days.span(from, to) })}</span>;
}

function Weeks({ items }: { items: FamilyComingItem[] }) {
  const t = useTranslations("coming");
  const days = useDays();
  return (
    <div className="space-y-4">
      {weeksOf(items).map((week) => (
        <section key={week.from} aria-labelledby={`family-coming-${week.from}`} className="space-y-1.5">
          <h3 id={`family-coming-${week.from}`} className="text-sm font-semibold">
            {t("week", { week: week.number })}{" "}
            <span className="font-normal text-muted-foreground">{days.span(week.from, shiftDay(week.from, 6))}</span>
          </h3>
          <ul className="divide-y rounded-md border">
            {week.items.map((item) => (
              <li key={`${item.type}-${item.id}`} className="space-y-1 px-3 py-2 text-sm">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{days.day(item.date)}</span>
                  <span
                    aria-hidden="true"
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: subjectColor(item.subjectId, item.subjectColor) }}
                  />
                  <span>{item.subject}</span>
                  <Badge variant={item.type === "EXAM" || item.type === "PLANNED_EXAM" ? "default" : "secondary"}>{t(`type.${item.type}`)}</Badge>
                  {item.cancelled ? <Badge variant="destructive">{t("cancelled")}</Badge> : null}
                  {item.start && item.end ? (
                    <span className="tabular-nums text-muted-foreground">
                      {item.start}–{item.end}
                    </span>
                  ) : null}
                </p>
                {item.title ? <p className={item.cancelled ? "line-through" : undefined}>{item.title}</p> : null}
                {item.details ? <p className="whitespace-pre-line text-muted-foreground">{item.details}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
