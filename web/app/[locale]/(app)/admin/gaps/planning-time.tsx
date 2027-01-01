"use client";

import { useId, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { LunchWindow } from "@/lib/gaps";
import { planningWeek, STRETCH_LIMIT_MINUTES, type PlanningLesson, type TeacherWeek } from "@/lib/planning-time";
import { useScheduleVersionDetail, useScheduleVersions } from "@/lib/queries";
import type { AvailabilityConstraint } from "@/lib/types";
import { useTeacherDuties } from "@/lib/staffing-queries";
import { isoWeek, startOfIsoWeek } from "@/lib/utils";
import { useSupervisionRota } from "../supervision/use-supervision";

/*
 * PLANERINGSTID OCH RASTER (G3): a table of one week, per teacher, counted in lib/planning-time.ts. Loaded when asked for: the rastvakt, the uppdrag and the
 * versions are read only then. A report: nothing is judged, stopped or saved. A week counted without its rastvakt or uppdrag would show time nobody has, so it
 * is not shown without them. Text is foreground throughout, as on the page that holds it (page.tsx, its head).
 */

export interface PlanningTimeProps {
  year: { id: string; startDate: string; endDate: string };
  lessons: readonly PlanningLesson[];
  constraints: readonly AvailabilityConstraint[];
  lunch: LunchWindow | null;
  teachers: ReadonlyArray<{ id: string; label: string }>;
}

const NONE = "none";
// The page's own CONTROL edge and PROSE (page.tsx), which a page file cannot export.
const CONTROL = "h-11 w-full border-muted-foreground sm:w-64";
const PROSE = "max-w-prose leading-relaxed text-foreground";

const localDay = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

function parsed(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!);
}

/** Today where the year holds it; else the first whole week of the year, since a year may start on a Saturday. */
function startWeek(year: { startDate: string; endDate: string }, today: string): string {
  if (today >= year.startDate.slice(0, 10) && today <= year.endDate.slice(0, 10)) return today;
  const first = parsed(year.startDate.slice(0, 10));
  const monday = startOfIsoWeek(first);
  if (monday < first) monday.setDate(monday.getDate() + 7);
  return localDay(monday);
}

export default function PlanningTime({ year, lessons, constraints, lunch, teachers }: PlanningTimeProps) {
  const t = useTranslations("gaps.planning");
  const tDays = useTranslations("days");
  const tGaps = useTranslations("gaps");
  const ids = { week: useId(), version: useId(), caption: useId() };
  const [date, setDate] = useState(() => startWeek(year, localDay(new Date())));
  const [versionId, setVersionId] = useState(NONE);
  const rota = useSupervisionRota(year.id);
  const duties = useTeacherDuties(year.id);
  const versions = useScheduleVersions(year.id);
  const version = useScheduleVersionDetail(versionId === NONE ? null : versionId);

  const monday = localDay(startOfIsoWeek(parsed(date)));
  const week = isoWeek(parsed(monday));
  const teacherIds = useMemo(() => teachers.map((teacher) => teacher.id), [teachers]);
  const within = useMemo(() => ({ from: year.startDate.slice(0, 10), to: year.endDate.slice(0, 10) }), [year.startDate, year.endDate]);
  // The field keeps what is written, since a date is typed a figure at a time; a day that is not of the year is only not counted.
  const outsideYear = !(/^\d{4}-/.test(date) && date >= within.from && date <= within.to);
  const shifts = rota.data?.shifts;
  const uppdrag = duties.data;

  const now = useMemo(
    () => (shifts && uppdrag && !outsideYear ? planningWeek({ lessons, shifts, duties: uppdrag, constraints, lunch, monday, teacherIds, within }) : null),
    [shifts, uppdrag, outsideYear, lessons, constraints, lunch, monday, teacherIds, within],
  );
  const versionLessons = version.data?.lessons;
  const before = useMemo(
    () =>
      shifts && uppdrag && versionLessons && !outsideYear
        ? planningWeek({
            lessons: versionLessons.map((lesson) => ({ ...lesson, coTeacherId: lesson.coTeacherId ?? null, startDate: lesson.startDate ?? null, endDate: lesson.endDate ?? null })),
            shifts,
            duties: uppdrag,
            constraints,
            lunch,
            monday,
            teacherIds,
            within,
          })
        : null,
    [shifts, uppdrag, outsideYear, versionLessons, constraints, lunch, monday, teacherIds, within],
  );

  const duration = (minutes: number) => {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return tGaps("durationMinutes", { minutes });
    if (rest === 0) return tGaps("durationHoursOnly", { hours });
    return tGaps("durationHours", { hours, minutes: rest });
  };

  // A re-read that fails leaves the table of what was read before; only with nothing to show is it said.
  if ((rota.isError && !rota.data) || (duties.isError && !duties.data)) {
    return (
      <p className={`text-sm font-medium ${PROSE}`} role="alert">
        {t("readFailed")}
      </p>
    );
  }

  const byTeacher = (weeks: TeacherWeek[] | null) => new Map((weeks ?? []).map((entry) => [entry.teacherId, entry]));
  const current = byTeacher(now);
  const saved = byTeacher(before);
  const rows = teachers.filter((teacher) => current.has(teacher.id) || saved.has(teacher.id)).sort((a, b) => a.label.localeCompare(b.label, "sv"));
  const weekdays = [...new Set([1, 2, 3, 4, 5, ...[...(now ?? []), ...(before ?? [])].flatMap((entry) => entry.days.map((day) => day.day))])].sort((a, b) => a - b);

  /** A figure of the week on screen, with the version's before it where the two differ. */
  const pair = (was: string, is: string) =>
    before === null || was === is ? (
      is
    ) : (
      <>
        <span>
          <span className="sr-only">{t("inVersion")} </span>
          {was}
        </span>
        <span aria-hidden="true"> → </span>
        <span>
          <span className="sr-only">{t("now")} </span>
          {is}
        </span>
      </>
    );
  const dayCell = (teacherId: string, day: number) => {
    const is = current.get(teacherId)?.days.find((entry) => entry.day === day);
    const was = saved.get(teacherId)?.days.find((entry) => entry.day === day);
    const block = (entry: typeof is) => (entry ? duration(entry.longestBlock) : "–");
    return (
      <>
        {pair(block(was), block(is))}
        {is && is.longestStretch > STRETCH_LIMIT_MINUTES ? <span className="block text-xs font-medium">{t("stretch", { duration: duration(is.longestStretch) })}</span> : null}
      </>
    );
  };
  const total = (teacherId: string, key: "shortHoles" | "daysOverLimit") => pair(String(saved.get(teacherId)?.[key] ?? "–"), String(current.get(teacherId)?.[key] ?? "–"));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor={ids.week}>{t("weekLabel")}</Label>
          <Input
            id={ids.week}
            type="date"
            className={CONTROL}
            min={year.startDate.slice(0, 10)}
            max={year.endDate.slice(0, 10)}
            value={date}
            onChange={(event) => event.target.value && setDate(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={ids.version}>{t("compareLabel")}</Label>
          <Select value={versionId} onValueChange={setVersionId}>
            <SelectTrigger id={ids.version} className={CONTROL}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE} className="min-h-11 py-2">
                {t("compareNone")}
              </SelectItem>
              {(versions.data ?? []).map((entry) => (
                <SelectItem key={entry.id} value={entry.id} className="min-h-11 py-2">
                  {entry.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className={`text-sm ${PROSE}`} role="status">
        {outsideYear ? t("outsideYear") : t(week % 2 === 1 ? "weekOdd" : "weekEven", { week })}
        {versionId !== NONE && version.isPending ? ` ${t("versionReading")}` : ""}
        {version.isError ? ` ${t("versionFailed")}` : ""}
        {versions.isError && !versions.data ? ` ${t("versionsFailed")}` : ""}
      </p>

      {outsideYear ? null : now === null ? (
        <p className={`text-sm ${PROSE}`} aria-busy="true">
          {t("reading")}
        </p>
      ) : rows.length === 0 ? (
        <p className={`text-sm ${PROSE}`}>{t("none")}</p>
      ) : (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-labelledby={ids.caption}>
          <table className="w-full text-left text-sm">
            <caption id={ids.caption} className="pb-2 text-left font-medium">
              {t("tableLabel")}
            </caption>
            <thead>
              <tr className="border-b">
                <th scope="col" className="py-2 pr-3 font-medium">
                  {t("teacher")}
                </th>
                {weekdays.map((day) => (
                  <th key={day} scope="col" className="px-2 py-2 font-medium">
                    {tDays(String(day))}
                  </th>
                ))}
                <th scope="col" className="px-2 py-2 font-medium">
                  {t("shortHoles")}
                </th>
                <th scope="col" className="py-2 pl-2 font-medium">
                  {t("daysOver")}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((teacher) => (
                <tr key={teacher.id} className="border-b align-top last:border-0">
                  <th scope="row" className="py-2 pr-3 font-normal">
                    {teacher.label}
                  </th>
                  {weekdays.map((day) => (
                    <td key={day} className="px-2 py-2 tabular-nums">
                      {dayCell(teacher.id, day)}
                    </td>
                  ))}
                  <td className="px-2 py-2 tabular-nums">{total(teacher.id, "shortHoles")}</td>
                  <td className="py-2 pl-2 tabular-nums">{total(teacher.id, "daysOverLimit")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className={`text-xs ${PROSE}`}>{t("footnote")}</p>
      {versionId !== NONE ? <p className={`text-xs ${PROSE}`}>{t("versionNote")}</p> : null}
    </div>
  );
}
