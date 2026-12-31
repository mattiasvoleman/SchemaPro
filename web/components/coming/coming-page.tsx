"use client";

import { Suspense, lazy, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CalendarClock, Plus } from "lucide-react";
import {
  draftOf,
  longerRange,
  mayShowMore,
  newDraft,
  weeksOf,
  type ComingDraft,
  type ComingItem,
} from "@/lib/coming";
import { useComing } from "@/lib/coming-queries";
import { shiftDay } from "@/lib/lesson-log";
import { useActiveYear, useGroups } from "@/lib/queries";
import { subjectColor } from "@/lib/utils";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { LoadError } from "@/components/ui/load-error";
import { NativeSelect } from "@/components/ui/native-select";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";

/* The dialog is fetched on the first click (React.lazy, not next/dynamic, whose loader costs 1.4 KB of its own). */
const ComingTaskDialog = lazy(() =>
  import("@/components/coming/coming-task-dialog").then((module) => ({ default: module.ComingTaskDialog })),
);

/*
 * KOMMANDE: the tests, hand-ins, dated homework and booked exams ahead, by week. /teacher/kommande for every teacher and /admin/kommande for the administrator, one
 * component. A teacher reads the whole school's and may narrow to what they can change; who may change what is the gateway's answer (`mayEdit`).
 */
export function ComingPage({ audience, settings }: { audience: "teacher" | "admin"; settings?: (limit: number | null) => React.ReactNode }) {
  const t = useTranslations("coming");
  const [groupId, setGroupId] = useState<string | null>(null);
  const [mine, setMine] = useState(false);
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [draft, setDraft] = useState<ComingDraft | null>(null);
  const list = useComing(range, groupId);
  const data = list.data;

  const { activeYear } = useActiveYear();
  const groups = useGroups();
  const choices = useMemo(() => {
    const ofYear = (groups.data ?? []).filter((group) => !activeYear || group.academicYearId === activeYear.id);
    return {
      classes: ofYear.filter((group) => group.kind !== "TEACHING_GROUP"),
      teaching: ofYear.filter((group) => group.kind === "TEACHING_GROUP"),
    };
  }, [groups.data, activeYear]);

  const weeks = useMemo(() => weeksOf((data?.items ?? []).filter((item) => !mine || item.mayEdit)), [data, mine]);
  const shown = data ? { from: data.from, to: data.to } : null;

  return (
    <Page>
      <PageHeader
        title={t("title")}
        subtitle={audience === "admin" ? t("subtitleAdmin") : t("subtitleTeacher")}
        actions={
          <Button onClick={() => setDraft(newDraft({ groupId: groupId ?? undefined }))} data-writes="DRIFT">
            <Plus aria-hidden="true" />
            {t("add")}
          </Button>
        }
      />
      <div className="flex flex-wrap items-end gap-4 rounded-lg border bg-card p-4">
        <FormField id="coming-group" label={t("group")} className="min-w-0 sm:w-64">
          <NativeSelect value={groupId ?? ""} onChange={(event) => setGroupId(event.target.value === "" ? null : event.target.value)}>
            <option value="">{t("allGroups")}</option>
            {choices.classes.length > 0 ? (
              <optgroup label={t("classes")}>
                {choices.classes.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {choices.teaching.length > 0 ? (
              <optgroup label={t("teachingGroups")}>
                {choices.teaching.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </NativeSelect>
        </FormField>
        {audience === "teacher" ? (
          <label className="flex min-h-9 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" checked={mine} onChange={(event) => setMine(event.target.checked)} />
            {t("onlyMine")}
          </label>
        ) : null}
      </div>

      {list.isError ? (
        <LoadError title={t("loadFailed")} hint={t("loadFailedHint")} headingLevel={2} />
      ) : !data ? (
        <div aria-busy="true">
          <Skeleton className="h-48 w-full" />
        </div>
      ) : weeks.length === 0 ? (
        <EmptyState icon={CalendarClock} title={mine ? t("emptyMine") : t("empty")} description={t("emptyHint")} headingLevel={2} />
      ) : (
        <div className="space-y-4">
          {weeks.map((week) => (
            <WeekCard key={week.from} from={week.from} number={week.number} items={week.items} onEdit={(item) => setDraft(draftOf(item))} />
          ))}
        </div>
      )}

      {shown && !list.isError ? (
        <ShownRange
          from={shown.from}
          to={shown.to}
          onMore={mayShowMore(shown) ? () => setRange(longerRange(shown)) : undefined}
          busy={list.isFetching}
        />
      ) : null}

      {data && settings ? settings(data.weeklyLimit) : null}

      {draft ? (
        <Suspense fallback={null}>
          <ComingTaskDialog key={draft.id ?? "new"} draft={draft} open onOpenChange={(next) => (next ? undefined : setDraft(null))} />
        </Suspense>
      ) : null}
    </Page>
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

function ShownRange({ from, to, onMore, busy }: { from: string; to: string; onMore?: () => void; busy: boolean }) {
  const t = useTranslations("coming");
  const days = useDays();
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <span>{t("shown", { range: days.span(from, to) })}</span>
      {onMore ? (
        <Button variant="outline" size="sm" onClick={onMore} disabled={busy}>
          {t("showMore")}
        </Button>
      ) : null}
    </div>
  );
}

function WeekCard({ from, number, items, onEdit }: { from: string; number: number; items: ComingItem[]; onEdit: (item: ComingItem) => void }) {
  const t = useTranslations("coming");
  const days = useDays();
  return (
    <SectionCard id={`coming-week-${from}`} title={t("week", { week: number })} description={days.span(from, shiftDay(from, 6))}>
      <ul className="divide-y">
        {items.map((item) => (
          <li key={`${item.type}-${item.id}`} className="flex flex-col items-start gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0 sm:flex-row">
            <span className="text-sm font-medium sm:w-28 sm:shrink-0">{days.day(item.date)}</span>
            <div className="w-full min-w-0 space-y-1 break-words sm:flex-1">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: subjectColor(item.subjectId, item.subjectColor) }}
                />
                <span className="font-medium">{item.subject}</span>
                <span className="text-muted-foreground">{item.groups.join(", ")}</span>
                <Badge variant={item.type === "EXAM" || item.type === "PLANNED_EXAM" ? "default" : "secondary"}>{t(`type.${item.type}`)}</Badge>
                {item.cancelled ? <Badge variant="destructive">{t("cancelled")}</Badge> : null}
                {item.start && item.end ? (
                  <span className="text-muted-foreground">
                    {item.start}–{item.end}
                  </span>
                ) : null}
              </div>
              {item.title ? <p className={item.cancelled ? "text-sm line-through" : "text-sm"}>{item.title}</p> : null}
              {item.details ? <p className="whitespace-pre-line text-sm text-muted-foreground">{item.details}</p> : null}
              {item.writtenBy ? <p className="text-xs text-muted-foreground">{t("writtenBy", { name: item.writtenBy })}</p> : null}
            </div>
            {draftOf(item) ? (
              <Button
                variant="outline"
                size="sm"
                data-writes="DRIFT"
                aria-label={t("changeNamed", { title: item.title ?? "", group: item.groups.join(", "), date: days.day(item.date) })}
                onClick={() => onEdit(item)}
              >
                {t("change")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}
