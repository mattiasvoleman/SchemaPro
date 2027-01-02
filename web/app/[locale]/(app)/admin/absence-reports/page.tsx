"use client";

import { lazy, Suspense, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { useProfile } from "@/components/profile-context";
import { DialogLoadBoundary } from "@/components/schedule/dialog-load-boundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DateField } from "@/components/ui/date-field";
import { FormField } from "@/components/ui/form-field";
import { LoadError } from "@/components/ui/load-error";
import { SearchField } from "@/components/ui/search-field";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { byClass, DAY_LIMIT, isCapped, pupilCount } from "@/lib/absence-desk";
import { profileWrites } from "@/lib/admin-areas";
import { apiErrorText } from "@/lib/api-error-text";
import { useAbsenceReportActions, useAbsenceReports } from "@/lib/guardian-queries";
import { schoolToday } from "@/lib/scope-assessment-form";
import type { AbsenceReport } from "@/lib/types";

// The box and its search are fetched when it is first opened.
const lazyDesk = () => lazy(() => import("@/components/absence/report-desk-dialog").then((module) => ({ default: module.ReportDeskDialog })));
let ReportDeskDialog = lazyDesk();

/** *Frånvaroanmälda*: the school's reports of one day, class by class, and the box that a call to the school is written in. */
export default function AbsenceReportsPage() {
  const t = useTranslations("absenceDesk");
  const tGuardian = useTranslations("guardian");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const { profile, school } = useProfile();
  const writes = profileWrites(profile.adminProfile === undefined ? "FULL" : profile.adminProfile, "DRIFT");
  const today = schoolToday(school?.timezone ?? "Europe/Stockholm");

  const [chosenDay, setDay] = useState<string | null>(null);
  const day = chosenDay ?? today;
  const [filter, setFilter] = useState("");
  const [box, setBox] = useState<{ open: boolean; changing: AbsenceReport | null; used: boolean; load: number }>({ open: false, changing: null, used: false, load: 0 });
  const [removing, setRemoving] = useState<AbsenceReport | null>(null);
  const reports = useAbsenceReports({ date: day });
  const { remove } = useAbsenceReportActions();

  const rows = reports.data ?? [];
  const groups = byClass(rows, filter);
  const openBox = (changing: AbsenceReport | null) => setBox((current) => ({ ...current, open: true, changing, used: true }));

  const dayText = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(
    new Date(`${day}T12:00:00Z`),
  );

  const spanText = (report: AbsenceReport) => {
    if (!report.startTime || !report.endTime) return tGuardian("fullDay");
    const from = report.startTime.slice(0, 5);
    const to = report.endTime.slice(0, 5);
    if (from === "00:00") return t("until", { time: to });
    if (to === "23:59") return t("from", { time: from });
    return `${from}–${to}`;
  };

  const byText = (report: AbsenceReport) => {
    const kind = report.reporter?.kind ?? "UNKNOWN";
    return kind === "SCHOOL" ? t("bySchool", { name: report.reporter?.name ?? "" }) : t(`by${kind}`);
  };

  const nameOf = (report: AbsenceReport) => (report.pupil ? `${report.pupil.firstName} ${report.pupil.lastName}` : "—");

  const doRemove = async () => {
    if (!removing) return;
    try {
      await remove.mutateAsync(removing.id);
      toast.success(tCommon("deleted"));
      setRemoving(null);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  return (
    <Page>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          writes ? (
            <Button onClick={() => openBox(null)}>
              <Plus aria-hidden="true" />
              {t("report")}
            </Button>
          ) : null
        }
      />
      <div className="flex flex-wrap items-end gap-4">
        <FormField id="desk-day" label={tGuardian("date")}>
          <DateField id="desk-day" label={tGuardian("date")} value={day} onChange={setDay} />
        </FormField>
        <SearchField id="desk-filter" label={t("filter")} value={filter} onValueChange={setFilter} autoComplete="off" />
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {reports.data ? `${t("count", { count: pupilCount(rows), day: dayText })}${isCapped(rows) ? ` ${t("capped", { count: DAY_LIMIT })}` : ""}` : null}
      </p>

      {reports.isError ? (
        <LoadError title={t("failed")} hint={t("failedHint")} headingLevel={2} />
      ) : reports.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">{rows.length === 0 ? t("empty") : t("noMatch")}</p>
      ) : (
        groups.map((group, index) => (
          <SectionCard key={group.className ?? ""} id={`desk-class-${index}`} title={group.className ?? t("noClass")}>
            <ul className="divide-y">
              {group.rows.map((report) => (
                <li key={report.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <div className="min-w-0 space-y-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{nameOf(report)}</span>
                      {report.pupil?.protectedIdentity ? <Badge variant="warning">{t("protected")}</Badge> : null}
                    </p>
                    <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
                      <span className="tabular-nums">{spanText(report)}</span>
                      <Badge variant="secondary">{tGuardian(`type${report.type}`)}</Badge>
                      <span>{byText(report)}</span>
                    </p>
                    {report.note ? <p className="break-words text-muted-foreground">{report.note}</p> : null}
                  </div>
                  {writes && report.removable && report.reporter?.kind !== "LEAVE" ? (
                    <div className="flex gap-1">
                      <Button variant="ghost" size="sm" aria-label={t("changeFor", { name: nameOf(report) })} onClick={() => openBox(report)}>
                        <Pencil aria-hidden="true" />
                        {t("change")}
                      </Button>
                      <Button variant="ghost" size="sm" aria-label={t("removeFor", { name: nameOf(report) })} onClick={() => setRemoving(report)}>
                        <Trash2 aria-hidden="true" />
                        {tCommon("delete")}
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </SectionCard>
        ))
      )}

      {box.used ? (
        <DialogLoadBoundary
          key={box.load}
          onError={() => {
            ReportDeskDialog = lazyDesk();
            setBox((current) => ({ ...current, used: false, open: false, load: current.load + 1 }));
            toast.error(tCommon("error"));
          }}
        >
          <Suspense fallback={null}>
            <ReportDeskDialog open={box.open} onOpenChange={(open) => setBox((current) => ({ ...current, open }))} today={today} changing={box.changing} />
          </Suspense>
        </DialogLoadBoundary>
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={removing ? t("removeTitle", { name: nameOf(removing) }) : ""}
        description={removing?.reporter?.kind === "GUARDIAN" ? t("guardianNotTold") : t("removeBody")}
        confirmLabel={tCommon("delete")}
        destructive
        loading={remove.isPending}
        onConfirm={() => void doRemove()}
      />
    </Page>
  );
}
