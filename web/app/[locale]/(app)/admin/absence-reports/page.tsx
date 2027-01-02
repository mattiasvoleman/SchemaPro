"use client";

import { lazy, Suspense, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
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
import { absenceSpan } from "@/lib/absence-span";
import { profileWrites } from "@/lib/admin-areas";
import { ApiError } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import { GUARDIAN_KEYS } from "@/lib/guardian-keys";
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
  const queryClient = useQueryClient();
  // The row whose button opened a dialog goes with the report: focus then goes to the button above the list.
  const reportButton = useRef<HTMLButtonElement>(null);
  const rowGone = useRef(false);
  const backFromDialog = (event: Event) => {
    if (!rowGone.current) return;
    rowGone.current = false;
    event.preventDefault();
    reportButton.current?.focus();
  };

  const rows = reports.data ?? [];
  const groups = byClass(rows, filter);
  const openBox = (changing: AbsenceReport | null) => setBox((current) => ({ ...current, open: true, changing, used: true }));

  const dayText = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(
    new Date(`${day}T12:00:00Z`),
  );

  const spanText = (report: AbsenceReport) =>
    absenceSpan(report, { fullDay: () => tGuardian("fullDay"), until: (time) => t("until", { time }), onwards: (time) => t("from", { time }) });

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
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "ABSENCE_REPORT_NOT_FOUND") {
        toast.error(apiErrorText(error, tCommon));
        return;
      }
      // Gone already is gone: somebody else was first.
      toast.success(t("gone"));
      void queryClient.invalidateQueries({ queryKey: GUARDIAN_KEYS.absenceReports });
    }
    rowGone.current = true;
    setRemoving(null);
  };

  /** Says what the removal of the report asked about means beyond the list. */
  const removalText = (report: AbsenceReport) => {
    const kind = report.reporter?.kind;
    return t(kind === "GUARDIAN" ? "guardianNotTold" : kind === "PUPIL" ? "pupilNotTold" : kind === "LEAVE" ? "removeLeaveBody" : "removeBody");
  };

  return (
    <Page>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          writes ? (
            <Button ref={reportButton} onClick={() => openBox(null)}>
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
        {/* No number where the list could not be read again: the one from before may be wrong. A list as long as it may be counts at least. */}
        {reports.data && !reports.isError
          ? `${t(isCapped(rows) ? "countAtLeast" : "count", { count: pupilCount(rows), day: dayText })}${isCapped(rows) ? ` ${t("capped", { count: DAY_LIMIT })}` : ""}`
          : null}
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
                  {writes && report.removable ? (
                    <div className="flex gap-1">
                      {/* A day of a granted leave is not changed here: the leave is what was decided. It can be taken off the day. */}
                      {report.reporter?.kind === "LEAVE" ? null : (
                        <Button variant="ghost" size="sm" aria-label={t("changeFor", { name: nameOf(report) })} onClick={() => openBox(report)}>
                          <Pencil aria-hidden="true" />
                          {t("change")}
                        </Button>
                      )}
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
            <ReportDeskDialog
              open={box.open}
              onOpenChange={(open) => setBox((current) => ({ ...current, open }))}
              today={today}
              changing={box.changing}
              onReplaced={() => {
                rowGone.current = true;
              }}
              onCloseAutoFocus={backFromDialog}
            />
          </Suspense>
        </DialogLoadBoundary>
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={removing ? t("removeTitle", { name: removing.pupil?.protectedIdentity ? t("protectedName", { name: nameOf(removing) }) : nameOf(removing) }) : ""}
        description={removing ? removalText(removing) : undefined}
        confirmLabel={tCommon("delete")}
        destructive
        loading={remove.isPending}
        onConfirm={() => void doRemove()}
        onCloseAutoFocus={backFromDialog}
      />
    </Page>
  );
}
