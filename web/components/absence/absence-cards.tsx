"use client";

import { lazy, Suspense, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, Send, Trash2 } from "lucide-react";
import { PurgedNotice } from "@/components/retention/purged-notice";
import { DialogLoadBoundary } from "@/components/schedule/dialog-load-boundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadError } from "@/components/ui/load-error";
import { NativeSelect } from "@/components/ui/native-select";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import { useAbsenceReportActions, useAbsenceReports } from "@/lib/guardian-queries";
import type { AbsenceReport, AbsenceReportType } from "@/lib/types";
import { toDateString } from "@/lib/utils";

const TYPES: AbsenceReportType[] = ["SICK", "APPOINTMENT", "OTHER"];

/*
 * The confirmation before a report is taken back, fetched on its first open:
 * /guardian is the heaviest route of its tier, and Radix Dialog is in none of
 * its chunks. A chunk that does not arrive is said in a toast, and the next
 * open fetches afresh.
 */
const lazyConfirmDialog = () =>
  lazy(() => import("@/components/ui/confirm-dialog").then((module) => ({ default: module.ConfirmDialog })));
let ConfirmDialog = lazyConfirmDialog();

/** One a report can be about on the page. */
export interface AbsenceStudent {
  id: string;
  /** Today where their school is, YYYY-MM-DD: the gateway holds a report to it, and a browser abroad is on another day. */
  today: string;
  /** Where on the page a longer absence is applied for. */
  leaveHref: string;
  /** What the choice in the form and a reported row call them. Absent for the reader themself: nothing is chosen and no name written. */
  named?: { choice: string; row: string };
  /** No longer at the school: what was reported about them is still listed under their name, and nothing new is offered. */
  left?: boolean;
}

/*
 * What the two cards hold: the list, the writes and what the reader has filled in. The page calls this itself, outside any
 * skeleton or load error it draws in the cards' place, so that a form half filled in is still there when the cards come back,
 * and the list is asked for beside the page's own reads.
 */
export function useAbsenceForm() {
  const reportsQuery = useAbsenceReports();
  const absenceActions = useAbsenceReportActions();

  const [chosen, setChosen] = useState<string>("");
  // The dates are null until the reader picks one: the student's today.
  const [date, setDate] = useState<string | null>(null);
  // The last day of a report of several; null, or a day before the first, is the first day alone.
  const [until, setUntil] = useState<string | null>(null);
  const [fullDay, setFullDay] = useState(true);
  const [startTime, setStartTime] = useState("08:00");
  const [endTime, setEndTime] = useState("12:00");
  const [type, setType] = useState<AbsenceReportType>("SICK");
  const [note, setNote] = useState("");

  // The report a confirmation is about stays set while the dialog closes, so
  // its title does not empty under the fade.
  const [deleting, setDeleting] = useState<AbsenceReport | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmUsed, setConfirmUsed] = useState(false);
  const [confirmLoad, setConfirmLoad] = useState(0);

  return {
    reportsQuery, absenceActions, chosen, setChosen, date, setDate, until, setUntil, fullDay, setFullDay, startTime, setStartTime,
    endTime, setEndTime, type, setType, note, setNote, deleting, setDeleting, confirmOpen, setConfirmOpen, confirmUsed, setConfirmUsed,
    confirmLoad, setConfirmLoad,
  };
}

/*
 * "Anmäl frånvaro" and what has been reported: the guardian's page, about their children, and the page of a pupil of age,
 * about themself. Two cards, which take a cell each in the grid they stand in.
 */
export function AbsenceCards({
  students,
  onPastDay,
  onCameOfAge,
  form,
  note: aside,
}: {
  /** Whom a report can be made about; none leaves the note alone in the form's card. */
  students: AbsenceStudent[];
  /** Said above the form: who is not offered, and why. */
  note?: string | null;
  /** The gateway said the day has passed: answers true once today can be read again, and the form then goes there. */
  onPastDay: () => Promise<boolean>;
  /** The gateway said the child has come of age: the children are read again. A pupil's own page never hears it. */
  onCameOfAge?: () => Promise<unknown>;
  form: ReturnType<typeof useAbsenceForm>;
}) {
  const t = useTranslations("guardian");
  const tOwn = useTranslations("pupilAbsence");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const {
    reportsQuery, absenceActions, chosen, setChosen, date, setDate, until, setUntil, fullDay, setFullDay, startTime, setStartTime,
    endTime, setEndTime, type, setType, note, setNote, deleting, setDeleting, confirmOpen, setConfirmOpen, confirmUsed, setConfirmUsed,
    confirmLoad, setConfirmLoad,
  } = form;

  const byId = new Map(students.map((student) => [student.id, student]));
  // The one student who is not named is the reader, whose page shows their own rows.
  const own = students[0] !== undefined && students[0].named === undefined ? students[0] : null;
  const reports = (reportsQuery.data ?? []).filter((report) => own === null || report.studentId === own.id);

  const choices = students.filter((student) => !student.left);
  // One chosen before who is no longer offered (they have come of age, or left) is not kept.
  const selectedId = choices.some((student) => student.id === chosen) ? chosen : (choices[0]?.id ?? "");
  const selected = byId.get(selectedId);
  const todayOf = (id: string) => byId.get(id)?.today ?? toDateString(new Date());
  const reportToday = todayOf(selectedId);
  const reportDate = date ?? reportToday;
  const reportUntil = until !== null && until > reportDate ? until : reportDate;
  const several = reportUntil > reportDate;

  const rowName = (id: string) => byId.get(id)?.named?.row ?? "—";

  // A report's day is a date, not an instant: written in the reader's language, read on the UTC noon of that day so no
  // timezone moves it.
  const dayFormat = useMemo(
    () => new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
    [locale],
  );
  const dayText = (value: string) => dayFormat.format(new Date(`${value.slice(0, 10)}T12:00:00Z`));

  const doReport = async () => {
    if (!selectedId) return;
    try {
      // Several days are whole days: the times are one date's.
      const written = await absenceActions.report.mutateAsync({
        studentId: selectedId,
        date: reportDate,
        ...(several ? { endDate: reportUntil } : fullDay ? {} : { startTime, endTime }),
        type,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      const left = written?.alreadyReported?.length ?? 0;
      toast.success(written?.dates ? t("reportedDays", { count: written.dates.length }) : t("reported"), left > 0 ? { description: t("alreadyReported", { count: left }) } : undefined);
      setUntil(null);
      setNote("");
    } catch (error) {
      // The day turned while the page stood: the school's today is read again and the form goes there, so that whoever
      // meant today sends again.
      if (error instanceof ApiError && error.code === "ABSENCE_REPORT_PAST" && (await onPastDay())) {
        setDate(null);
        toast.error(t("passedDayReset"));
        return;
      }
      // The child came of age while the page stood: read again, so that the form offers them no more.
      if (error instanceof ApiError && error.code === "ABSENCE_PUPIL_IS_OF_AGE") await onCameOfAge?.();
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const doDeleteReport = async (id: string) => {
    try {
      await absenceActions.remove.mutateAsync(id);
      toast.success(tCommon("deleted"));
      setConfirmOpen(false);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const askDelete = (report: AbsenceReport) => {
    setConfirmUsed(true);
    setDeleting(report);
    setConfirmOpen(true);
  };

  return (
    <>
      {choices.length === 0 && !aside ? null : (
      <SectionCard id="absence-report" title={t("reportTitle")} description={t("reportBody")}>
        {aside ? <p className="mb-4 text-sm text-muted-foreground">{aside}</p> : null}
        <div className="space-y-4" hidden={choices.length === 0}>
          {own === null ? (
            <FormField id="absence-child" label={t("child")}>
              <NativeSelect value={selectedId} onChange={(e) => setChosen(e.target.value)}>
                {choices.map((student) => (
                  <option key={student.id} value={student.id}>
                    {student.named?.choice}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
            <FormField id="absence-date" label={t("date")}>
              <DateField
                label={t("date")}
                id="absence-date"
                min={reportToday}
                value={reportDate}
                onChange={(value) => {
                  setDate(value);
                  // A last day the first is moved past is forgotten, so it does not come back when the first is moved back.
                  setUntil((last) => (last !== null && value > last ? null : last));
                }}
              />
            </FormField>
            <FormField id="absence-until" label={t("until")}>
              <DateField
                label={t("until")}
                id="absence-until"
                min={reportDate}
                value={reportUntil}
                onChange={(value) => setUntil(value)}
              />
            </FormField>
            <FormField id="absence-type" label={t("absenceType")}>
              <NativeSelect
                value={type}
                onChange={(e) => setType(e.target.value as AbsenceReportType)}
              >
                {TYPES.map((value) => (
                  <option key={value} value={value}>
                    {t(`type${value}`)}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          </div>
          {/* The limit, and where a longer planned absence goes: the leave form, where it can be applied for here. */}
          <p className="break-words text-sm text-muted-foreground">
            {t("spanHint")}{" "}
            {selected?.leaveHref ? (
              <a href={selected.leaveHref} className="font-medium text-foreground underline underline-offset-4">
                {t("spanHintLink")}
              </a>
            ) : null}
          </p>
          {several ? (
            <p className="text-sm text-muted-foreground">{t("severalDays")}</p>
          ) : (
            <div className="flex items-center justify-between gap-4 rounded-md border p-3">
              <Label htmlFor="full-day">{t("fullDay")}</Label>
              <Switch id="full-day" checked={fullDay} onCheckedChange={setFullDay} />
            </div>
          )}
          {!several && !fullDay ? (
            <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
              <FormField id="absence-start" label={t("from")}>
                <Input
                  type="time"
                  className="tabular-nums"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                />
              </FormField>
              <FormField id="absence-end" label={t("to")}>
                <Input
                  type="time"
                  className="tabular-nums"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                />
              </FormField>
            </div>
          ) : null}
          <FormField id="absence-note" label={t("note")} optional>
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </FormField>
          <Button
            className="w-full"
            onClick={doReport}
            disabled={absenceActions.report.isPending || !selectedId || !reportDate}
          >
            {absenceActions.report.isPending ? (
              <>
                <Loader2 className="animate-spin" aria-hidden="true" />
                {t("sending")}
              </>
            ) : (
              <>
                <Send aria-hidden="true" />
                {t("reportSubmit")}
              </>
            )}
          </Button>
        </div>
      </SectionCard>
      )}

      <SectionCard id="absence-reports" title={t("reportsTitle")}>
        {reportsQuery.isLoading ? (
          <div aria-busy="true">
            <Skeleton className="h-16 w-full" />
          </div>
        ) : reportsQuery.isError ? (
          <LoadError variant="inline" title={t("reportsLoadFailed")} hint={t("listsLoadFailedHint")} />
        ) : reports.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("reportsEmpty")}</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {reports.map((report) => {
              const name = own === null ? rowName(report.studentId) : null;
              const day = dayText(report.date);
              return (
                <li
                  key={report.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                >
                  <div className="min-w-0 space-y-1">
                    {name !== null ? <p className="font-medium">{name}</p> : null}
                    <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                      <span className="tabular-nums">
                        {day}
                        {report.startTime
                          ? ` · ${report.startTime.slice(0, 5)}–${report.endTime?.slice(0, 5) ?? ""}`
                          : ` · ${t("fullDay")}`}
                      </span>
                      <Badge variant="secondary">{t(`type${report.type}`)}</Badge>
                    </div>
                    {/* Why there is no button to take it back; who made it is not said. */}
                    {report.byOther && !report.removable ? <p className="text-muted-foreground">{t("reportedByOther")}</p> : null}
                  </div>
                  {/* The gateway says (removable): its reporter, from the
                      school's today on, wherever the browser is. */}
                  {(report.removable ?? report.date.slice(0, 10) >= todayOf(report.studentId)) ? (
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => askDelete(report)}
                      disabled={absenceActions.remove.isPending}
                      aria-label={name !== null ? t("deleteReportNamed", { name, date: day }) : tOwn("deleteNamed", { date: day })}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        <PurgedNotice kind="ABSENCE_REPORTS" />
      </SectionCard>

      {confirmUsed ? (
        <DialogLoadBoundary
          key={confirmLoad}
          onError={() => {
            toast.error(tCommon("confirmLoadFailed"));
            // React keeps a failed import's rejection for the life of its
            // lazy(); the next open needs a new one.
            ConfirmDialog = lazyConfirmDialog();
            setConfirmOpen(false);
            setConfirmUsed(false);
            setConfirmLoad((attempt) => attempt + 1);
          }}
        >
          <Suspense fallback={null}>
            <ConfirmDialog
              open={confirmOpen}
              onOpenChange={setConfirmOpen}
              title={
                deleting === null
                  ? ""
                  : own === null
                    ? t("deleteReportTitle", { name: rowName(deleting.studentId), date: dayText(deleting.date) })
                    : tOwn("deleteTitle", { date: dayText(deleting.date) })
              }
              description={own === null ? t("deleteReportBody") : tOwn("deleteBody")}
              confirmLabel={tCommon("delete")}
              loading={absenceActions.remove.isPending}
              onConfirm={() => {
                if (deleting) void doDeleteReport(deleting.id);
              }}
            />
          </Suspense>
        </DialogLoadBoundary>
      ) : null}
    </>
  );
}
