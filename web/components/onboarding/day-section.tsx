"use client";

import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DateField } from "@/components/ui/date-field";
import { FormField } from "@/components/ui/form-field";
import { SectionCard } from "@/components/ui/section-card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { absenceSpan } from "@/lib/absence-span";
import { ApiError, api } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import { lessonMarks, lessonState } from "@/lib/family-schedule";
import { GUARDIAN_KEYS } from "@/lib/guardian-keys";
import { useFamilySchedule } from "@/lib/guardian-schedule-queries";
import { dayRows, excusable, excuseLessons, leftWithMark, type DayRow, type PupilDayResult, type RegisterMark } from "@/lib/pupil-day";
import type { AbsenceReport } from "@/lib/types";
import { cn } from "@/lib/utils";

const DAY_ID = "elev-dag";

const MARKS: readonly RegisterMark[] = ["PRESENT", "LATE", "EXCUSED", "ABSENT"];

const MARK_BADGE: Record<RegisterMark, "success" | "warning" | "secondary" | "destructive"> = {
  PRESENT: "success",
  LATE: "warning",
  EXCUSED: "secondary",
  ABSENT: "destructive",
};

// A day older than the family's route answers is refused (400): asked again it is refused again, and the page waits for it.
const refusedIsFinal = (failures: number, error: unknown) => failures < 1 && !(error instanceof ApiError && error.status >= 400 && error.status < 500);

export interface DaySectionProps {
  studentId: string;
  /** The school's today. */
  today: string;
  timezone: string;
  /** Writes Drift: opens the register and changes it from here. */
  writes: boolean;
}

/**
 * I dag: what the one who answers the phone asks about a pupil. The day's absence reports, each lesson with what the
 * schedule and the register say of it, *Gör giltiga* for the invalid absence that a report covers, and *Ändra märket*
 * where the pupil has left a lesson they are marked on, which its register no longer lists them on.
 */
export function DaySection({ studentId, today, timezone, writes }: DaySectionProps) {
  const t = useTranslations("pupilDay");
  const tCommon = useTranslations("common");
  const tDesk = useTranslations("absenceDesk");
  const tGuardian = useTranslations("guardian");
  const tWeek = useTranslations("guardian.schedule");
  const tMark = useTranslations("schedule.mark");
  const locale = useLocale();
  const queryClient = useQueryClient();
  const [date, setDate] = useState(today);
  const [asked, setAsked] = useState<DayRow[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [changing, setChanging] = useState<{ row: DayRow; was: RegisterMark; to: RegisterMark } | null>(null);
  // After the writes the button that opened the question goes away with the last invalid lesson; a question that was left goes back to it.
  const written = useRef(false);

  const registerPath = `/api/v1/attendance/pupils/${studentId}?date=${date}`;
  const askRegister = () => api.get<PupilDayResult>(registerPath);
  const readRegister = async () => (await askRegister()).lessons;
  // Read again every time the page is drawn anew: the register is opened from here, and its save knows nothing of this key.
  const register = useQuery({ queryKey: ["pupilDay", studentId, date], queryFn: askRegister, retry: false, refetchOnMount: "always" });
  const week = useFamilySchedule(studentId, date, refusedIsFinal);
  const reports = useQuery({
    queryKey: [...GUARDIAN_KEYS.absenceReports, "day", studentId, date],
    queryFn: () => api.get<AbsenceReport[]>(`/api/v1/absence-reports?date=${date}&studentId=${studentId}`),
    retry: false,
  });

  // The week of the date before is kept on screen by the read itself, and says nothing of this day.
  // A read that failed on the way back says nothing either: what it held before may be the day as it was.
  const weekRead = !week.isError && !week.isPlaceholderData && week.data !== undefined;
  const pending = register.isPending || (week.isPending && !week.isError) || week.isPlaceholderData;
  const planned = weekRead ? week.data.lessons.filter((lesson) => lesson.date === date) : null;
  const held = register.isError ? null : (register.data?.lessons ?? null);
  const classSince = register.isError ? null : (register.data?.classSince ?? null);
  const rows = dayRows(planned, held, weekRead ? week.data.timezone : timezone);
  const toExcuse = writes && held ? excusable(held) : [];

  const dayHeading = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(
    new Date(`${date}T12:00:00Z`),
  );
  const title = date === today ? t("title") : dayHeading.charAt(0).toLocaleUpperCase(locale) + dayHeading.slice(1);
  const classBegan =
    classSince === null
      ? null
      : new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", {
          day: "numeric",
          month: "long",
          ...(classSince.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
          timeZone: "UTC",
        }).format(new Date(`${classSince}T12:00:00Z`));
  const nameOf = (row: DayRow) => t("lesson", { time: row.start, subject: row.subject });
  const namesOf = (named: DayRow[]) => named.map(nameOf).join(", ");

  const reportLine = (report: AbsenceReport) =>
    [
      absenceSpan(report, { fullDay: () => t("wholeDay"), until: (time) => t("lateUntil", { time }), onwards: (time) => t("leavesFrom", { time }) }),
      tGuardian(`type${report.type}`).toLocaleLowerCase(locale),
      tDesk(`alreadyBy${report.reporter?.kind ?? "UNKNOWN"}`, { name: report.reporter?.name ?? "" }),
    ].join(", ");

  const excuse = async () => {
    const ids = (asked ?? []).map((row) => row.lessonId);
    const named = asked ?? [];
    const listed = (which: string[]) => namesOf(named.filter((row) => which.includes(row.lessonId)));
    setSaving(true);
    try {
      const outcome = await excuseLessons(ids, readRegister, (lesson) =>
        api.post("/api/v1/attendance/report", {
          calendarLessonId: lesson.lessonId,
          // The note is sent as it stands: the register's write empties one it is not given.
          records: [{ studentId, status: "EXCUSED", ...(lesson.note === null ? {} : { note: lesson.note }) }],
        }),
      );
      if (outcome.kind !== "read") {
        toast.error(t(outcome.kind === "unread" ? "excuseUnread" : "excuseUnknown"));
        return;
      }
      const lines = [
        outcome.done > 0 ? t("excused", { count: outcome.done }) : null,
        outcome.changed.length > 0 ? t("excuseChanged", { lessons: listed(outcome.changed) }) : null,
        outcome.remaining.length > 0 && outcome.error !== null ? apiErrorText(outcome.error, tCommon) : null,
        outcome.remaining.length > 0 ? t("excuseRemaining", { lessons: listed(outcome.remaining) }) : null,
      ].filter((line): line is string => line !== null);
      if (outcome.remaining.length > 0) toast.error(lines.join(" "));
      else toast.success(lines.join(" "));
    } finally {
      written.current = true;
      setSaving(false);
      setAsked(null);
      void queryClient.invalidateQueries({ queryKey: ["pupilDay", studentId] });
      void queryClient.invalidateQueries({ queryKey: ["lessonAttendance"] });
    }
  };

  const changeMark = async () => {
    if (!changing) return;
    const { row, was, to } = changing;
    if (to === was) {
      setChanging(null);
      return;
    }
    setSaving(true);
    try {
      // Read again at the moment of the change, as *Gör giltiga* does: a mark somebody has changed since is not written over.
      const now = (await readRegister()).find((lesson) => lesson.lessonId === row.lessonId);
      if (now?.status !== was) {
        toast.error(t("markMoved"));
        return;
      }
      const answer = await api.post<{ updated: number }>("/api/v1/attendance/report", {
        calendarLessonId: row.lessonId,
        records: [{ studentId, status: to, ...(now.note === null ? {} : { note: now.note }) }],
      });
      if (answer.updated > 0) toast.success(t("markSaved"));
      else toast.error(t("markMoved"));
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    } finally {
      setSaving(false);
      setChanging(null);
      void queryClient.invalidateQueries({ queryKey: ["pupilDay", studentId] });
      void queryClient.invalidateQueries({ queryKey: ["lessonAttendance"] });
    }
  };

  return (
    <SectionCard id={DAY_ID} title={title} tabIndex={-1}>
      <div className="max-w-xs">
        <FormField id="pupil-day" label={t("date")}>
          {/* An emptied box keeps the day that is shown. */}
          <DateField id="pupil-day" label={t("date")} value={date} onChange={(value) => value && setDate(value)} />
        </FormField>
      </div>

      {reports.isError ? (
        <p className="text-sm">{t("reportsFailed")}</p>
      ) : reports.data ? (
        reports.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noReports")}</p>
        ) : (
          <div className="text-sm">
            <h3 className="font-medium">{t("reports")}</h3>
            <ul className="list-none">
              {reports.data.map((report) => (
                <li key={report.id}>{reportLine(report)}</li>
              ))}
            </ul>
          </div>
        )
      ) : null}

      {pending ? (
        <div role="status">
          <span className="sr-only">{t("loading")}</span>
          <Skeleton className="h-24 w-full" />
        </div>
      ) : register.isError && week.isError ? (
        <p className="text-sm">{t("bothFailed")}</p>
      ) : (
        <>
          {register.isError ? <p className="text-sm">{t("noRegister")}</p> : null}
          {week.isError ? <p className="text-sm">{t("noSchedule")}</p> : null}
          {classBegan ? <p className="text-sm">{t("classSince", { date: classBegan })}</p> : null}
          {rows.length === 0 ? (
            register.isError || week.isError || classBegan ? null : (
              <p className="text-sm text-muted-foreground">{t("noLesson")}</p>
            )
          ) : (
            <ul className="space-y-2">
              {rows.map((row) => {
                const cancelled = row.register?.cancelled ?? row.schedule?.status === "CANCELLED";
                const substitute = row.schedule !== null && lessonState(row.schedule) === "substitute";
                const place = row.schedule ? [row.schedule.room, ...row.schedule.teachers].filter(Boolean).join(" · ") : "";
                const marks = row.schedule
                  ? lessonMarks(row.schedule, locale, {
                      moved: tMark("moved"),
                      movedFrom: (when) => tMark("movedFrom", { when }),
                      study: tMark("study"),
                      otherGroup: tMark("otherGroup"),
                      newRoom: tMark("newRoom"),
                    })
                  : [];
                const mark = row.register?.status ?? null;
                return (
                  <li key={row.lessonId} className="flex flex-wrap items-start gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm">
                    <span className="tabular-nums">
                      {row.start}–{row.end}
                    </span>
                    <span className="min-w-0 flex-1 basis-40 break-words">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className={cn("min-w-0 font-medium [overflow-wrap:anywhere]", cancelled && "text-muted-foreground line-through")}>
                          {row.subject}
                        </span>
                        {cancelled ? <Badge variant="destructive">{tWeek("cancelled")}</Badge> : null}
                        {!cancelled && substitute ? <Badge variant="warning">{tWeek("substitute")}</Badge> : null}
                        {mark ? <Badge variant={MARK_BADGE[mark]}>{t(`register${mark}`)}</Badge> : null}
                        {!mark && row.register?.registerMissing ? <Badge variant="outline">{t("registerMissing")}</Badge> : null}
                        {!mark && !cancelled && row.register?.ended && !row.register.registerMissing ? <Badge variant="outline">{t("noMark")}</Badge> : null}
                      </span>
                      {place ? <span className="block text-muted-foreground">{place}</span> : null}
                      {marks.length > 0 ? <span className="block font-medium">{marks.map((entry) => entry.text).join(" · ")}</span> : null}
                      {row.register?.note ? <span className="block">{t("note", { note: row.register.note })}</span> : null}
                      {writes && !cancelled && row.register && leftWithMark(row.register) ? <span className="block">{t("leftRoster")}</span> : null}
                    </span>
                    {writes && !cancelled && row.register && leftWithMark(row.register) ? (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={t("changeMarkFor", { subject: row.subject, time: row.start })}
                        onClick={() => setChanging({ row, was: row.register!.status!, to: row.register!.status! })}
                      >
                        {t("changeMark")}
                      </Button>
                    ) : writes && !cancelled ? (
                      <Link
                        href={`/teacher/attendance/${row.lessonId}`}
                        className="underline underline-offset-4"
                        aria-label={t("openRegisterFor", { subject: row.subject, time: row.start })}
                      >
                        {t("openRegister")}
                      </Link>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {toExcuse.length > 0 ? (
        <div className="flex justify-end">
          <Button variant="outline" size="sm" onClick={() => setAsked(rows.filter((row) => toExcuse.some((lesson) => lesson.lessonId === row.lessonId)))}>
            {t("excuse")}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={asked !== null}
        onOpenChange={(open) => {
          if (!open) setAsked(null);
        }}
        title={t("excuseTitle")}
        description={asked ? t("excuseBody", { lessons: namesOf(asked) }) : undefined}
        confirmLabel={t("excuse")}
        destructive={false}
        loading={saving}
        onConfirm={() => void excuse()}
        onCloseAutoFocus={(event) => {
          if (!written.current) return;
          written.current = false;
          event.preventDefault();
          document.getElementById(DAY_ID)?.focus();
        }}
      />
      <ConfirmDialog
        open={changing !== null}
        onOpenChange={(open) => {
          if (!open) setChanging(null);
        }}
        title={t("changeMarkTitle")}
        description={changing ? t("changeMarkBody", { lesson: nameOf(changing.row), mark: t(`register${changing.was}`).toLocaleLowerCase(locale) }) : undefined}
        confirmLabel={tCommon("save")}
        destructive={false}
        loading={saving}
        onConfirm={() => void changeMark()}
      >
        <FormField id="pupil-day-mark" label={t("newMark")}>
          {(control) => (
            <Select value={changing?.to ?? ""} onValueChange={(to) => setChanging((open) => open && { ...open, to: to as RegisterMark })}>
              <SelectTrigger {...control}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MARKS.map((mark) => (
                  <SelectItem key={mark} value={mark}>
                    {t(`register${mark}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </FormField>
      </ConfirmDialog>
    </SectionCard>
  );
}
