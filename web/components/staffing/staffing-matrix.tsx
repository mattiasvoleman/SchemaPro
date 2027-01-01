"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import {
  cellValue,
  dutyMinutesOf,
  useFormatPercent,
  groupsInSubject,
  matrixColumns,
  type UnitView,
  type WeekView,
} from "@/lib/staffing-view";
import { isJudged, percentSteps } from "@/lib/period-view";
import type { LoadStatus, TeacherLoad, TeacherLoadReport } from "@/lib/teacher-load";
import { LOAD_STATUS_VARIANT } from "@/lib/status-variants";
import { subjectColor } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { LoadBar } from "@/components/staffing/load-bar";

export interface StaffingMatrixProps {
  report: TeacherLoadReport;
  subjects: { id: string; name: string; code: string | null; color?: string | null }[];
  requirements: {
    subjectId: string;
    studentGroupId: string;
    teacherId: string | null;
    coTeacherId: string | null;
  }[];
  groupName: (groupId: string) => string;
  teacherName: (userId: string) => string;
  week: WeekView;
  unit: UnitView;
  onOpenTeacher: (userId: string) => void;
  /**
   * The teachers over the ordinance's highest level of teaching time (overScopeIds, SFS 2026:1487 3 §): marked beside
   * the status. The status itself is the school's riktmärke and is not touched.
   */
  overScope?: ReadonlySet<string>;
  /**
   * Of those, the ones over the ORDINANCE's level (overOrdinanceIds). The rest are over the level the rektor set, which is not the
   * ordinance's and is said in its own words. Absent: all of overScope are the ordinance's, as before the rektor could set a level.
   */
  overOrdinance?: ReadonlySet<string>;
}

/** The colours the manual names (OVER red, UNDER amber, OK green, NO_TARGET outline), from the app's one map. */
export function StatusBadge({ status }: { status: LoadStatus }) {
  const t = useTranslations("staffing");
  return <Badge variant={LOAD_STATUS_VARIANT[status]}>{t(`status${status}`)}</Badge>;
}

/**
 * Teachers down the side, subjects across the top, minutes (or the SCB
 * share) in the cells, and the six figures that answer "is this post full"
 * to the right, pinned there on a wide screen.
 *
 * The cells are read-only; the row opens a drawer about the person, and the
 * drawer is where a row's teacher is changed (Fas 2) — a cell sums several
 * groups, so it cannot say which timplanspost a click would mean. The order is the REPORT's order, which the gateway (and
 * the mirror) sort OVER first, then UNDER, OK and NO_TARGET, then by id: the
 * matrix is read to find the problem rows, so they are at the top. Nothing
 * here re-sorts, because a second sort would be a second opinion about which
 * row is the problem.
 *
 * STICKY, like the timplan: the container scrolls, the header is pinned to its
 * top, the name column to its left and, from xl up, the six figures to its right, so a
 * school with fifteen subjects can scroll sideways without losing whose row
 * it is reading or what the row adds up to. The offsets of the right-hand
 * columns are fixed widths and have to move together — see admin/requirements
 * for why `min-w`/`max-w` and not `w`.
 *
 * CONTRAST, MEASURED (HSL tokens from app/globals.css, 8-bit rounded; light,
 * then dark): foreground on card 18.69 / 15.43 for every number; muted-fg on
 * card 4.83 / 6.17 for the "—" of an empty cell, AA, which is the token the
 * whole product uses for secondary text; the status badges are the product's
 * own variants. The bar's own measurement is in load-bar.tsx.
 */
export function StaffingMatrix({
  report,
  subjects,
  requirements,
  groupName,
  teacherName,
  week,
  unit,
  onOpenTeacher,
  overScope,
  overOrdinance,
}: StaffingMatrixProps) {
  const t = useTranslations("staffing");
  const tAreas = useTranslations("adminAreas");
  const formatPercent = useFormatPercent();
  const columns = useMemo(() => matrixColumns(report, subjects), [report, subjects]);
  const colorOf = (id: string) =>
    subjectColor(id, subjects.find((subject) => subject.id === id)?.color ?? null);

  const teaching = (teacher: TeacherLoad) =>
    week === "peak" ? teacher.peakMinutesPerWeek : teacher.assignedMinutesPerWeek;
  // The uppdrag in the same week as the teaching beside them: the toppvecka
  // reads their own peak, where a dated uppdrag weighs its whole minutes.
  const duties = (teacher: TeacherLoad) => dutyMinutesOf(teacher, week);

  const stretchSummary = (teacher: TeacherLoad) =>
    (teacher.periods ?? [])
      .map((period) =>
        t("periodStatusLine", {
          from: period.from,
          to: period.to,
          // A stretch with no taught week has no verdict to give.
          status: isJudged(period)
            ? t(`status${period.status}`)
            : period.effectiveFrom === null
              ? t("periodNoWeek")
              : t("periodNoTeachingWeek"),
        }),
      )
      .join("; ");

  // Tjänst %: a post whose tjänstgöringsgrad changes during the year shows
  // each step, "100 → 50", said in full for a screen reader and on hover. One
  // step is the grad all year — a period over the whole year included.
  const percentCell = (teacher: TeacherLoad) => {
    // Roller i skolan: tjänst % is not shown to this reader.
    if (teacher.employment!.employmentPercent === null) {
      return <span className="text-xs text-muted-foreground">{tAreas("hrHidden")}</span>;
    }
    const steps = percentSteps(teacher.periods ?? []);
    if (steps.length <= 1) return formatPercent(steps[0] ?? teacher.employment!.employmentPercent);
    const said = t("periodPercentSteps", { steps: steps.map((step) => `${formatPercent(step)} %`).join(" → ") });
    return (
      <span title={said}>
        <span aria-hidden="true">{steps.map(formatPercent).join(" → ")}</span>
        <span className="sr-only">{said}</span>
      </span>
    );
  };

  const balanceText = (teacher: TeacherLoad) => {
    if (teacher.balanceMinutesPerWeek === null) return "—";
    const balance = teacher.balanceMinutesPerWeek;
    return balance > 0 ? `+${balance}` : String(balance);
  };

  return (
    <div className="max-h-[70vh] scroll-pt-16 overflow-auto rounded-lg border bg-card">
      <table className="w-full text-sm">
        <caption className="sr-only">{t("tableCaption")}</caption>
        <thead>
          <tr className="border-b">
            <th
              scope="col"
              className="sticky left-0 top-0 z-30 bg-card px-3 py-2.5 text-left text-xs font-medium text-muted-foreground"
            >
              {t("teacherHeader")}
            </th>
            {columns.map((subject) => (
              <th
                key={subject.id}
                scope="col"
                className="sticky top-0 z-20 border-l bg-card px-2 py-2.5 text-center"
              >
                <div className="flex flex-col items-center gap-1">
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: colorOf(subject.id) }}
                  />
                  <span className="max-w-24 truncate text-xs font-medium text-muted-foreground" title={subject.name}>
                    {subject.code ?? subject.name}
                  </span>
                </div>
              </th>
            ))}
            {/*
              Six columns, pinned to the right from xl up. Together they are
              37rem: on a phone they lay over the names, which could then be
              neither read nor pressed. Widths are the offsets of the ones to
              their left: bar 11rem (right-0), saldo 5rem (right-44), uppdrag
              5rem (right-64), undervisning 6rem (right-84), mål 5rem
              (right-108), tjänst 5rem (right-128).
            */}
            <th scope="col" className="sticky top-0 z-20 xl:right-[32rem] xl:z-30 min-w-20 max-w-20 border-l bg-card px-2 py-2.5 text-right text-xs font-medium text-muted-foreground">
              {t("employmentHeader")}
            </th>
            <th scope="col" className="sticky top-0 z-20 xl:right-[27rem] xl:z-30 min-w-20 max-w-20 border-l bg-card px-2 py-2.5 text-right text-xs font-medium text-muted-foreground">
              {t("targetHeader")}
            </th>
            <th scope="col" className="sticky top-0 z-20 xl:right-[21rem] xl:z-30 min-w-24 max-w-24 border-l bg-card px-2 py-2.5 text-right text-xs font-medium text-muted-foreground">
              {/* Under the Faktor model the column is räknad tid (minutes ×
                  the subject's factor), not lesson minutes: said in the header. */}
              {report.loadModel === "FACTOR"
                ? week === "peak"
                  ? t("teachingPeakHeaderFactor")
                  : t("teachingHeaderFactor")
                : week === "peak"
                  ? t("teachingPeakHeader")
                  : t("teachingHeader")}
            </th>
            <th scope="col" className="sticky top-0 z-20 xl:right-64 xl:z-30 min-w-20 max-w-20 border-l bg-card px-2 py-2.5 text-right text-xs font-medium text-muted-foreground">
              {week === "peak" ? t("dutyPeakHeader") : t("dutyHeader")}
            </th>
            <th scope="col" className="sticky top-0 z-20 xl:right-44 xl:z-30 min-w-20 max-w-20 border-l bg-card px-2 py-2.5 text-right text-xs font-medium text-muted-foreground">
              {t("balanceHeader")}
            </th>
            <th scope="col" className="sticky top-0 z-20 xl:right-0 xl:z-30 min-w-44 max-w-44 border-l bg-card px-3 py-2.5 text-left text-xs font-medium text-muted-foreground">
              {t("barHeader")}
            </th>
          </tr>
        </thead>
        <tbody>
          {report.teachers.map((teacher) => {
            const name = teacherName(teacher.userId);
            return (
              <tr key={teacher.userId} className="border-b last:border-0">
                <th scope="row" className="sticky left-0 z-10 bg-card px-3 py-2 text-left font-medium">
                  <button
                    type="button"
                    onClick={() => onOpenTeacher(teacher.userId)}
                    aria-label={t("openDrawer", { name })}
                    className="flex flex-col items-start gap-1 text-left hover:underline"
                  >
                    <span>{name}</span>
                    <StatusBadge status={teacher.status} />
                  </button>
                  {/* Beside the button, not in it: its aria-label ("Visa Anna Ek") is its whole name for assistive technology and
                      a button's children are presentational, so a mark inside it is seen and never heard. */}
                  {overScope?.has(teacher.userId) ? (
                    <div className="mt-1">
                      {(overOrdinance ?? overScope).has(teacher.userId) ? (
                        <Badge variant="destructive" title={t("scopeOverBadgeTitle")}>
                          {t("scopeOverBadge")}
                        </Badge>
                      ) : (
                        <Badge variant="destructive" title={t("scopeOverOwnBadgeTitle")}>
                          {t("scopeOverOwnBadge")}
                        </Badge>
                      )}
                    </div>
                  ) : null}
                  {/* A post that changes during the year (20261022120000): the
                      status above is its worst stretch, so the row says how
                      many periods there are and, for a screen reader and on
                      hover, each stretch's dates and status. */}
                  {(teacher.periods?.length ?? 0) > 0 ? (
                    // A div, not a p: the Badge is a div, which a paragraph cannot hold (g447 L-2).
                    <div className="mt-1" title={stretchSummary(teacher)}>
                      <Badge variant="outline">
                        {t("periodsBadge", {
                          count: teacher.periods!.filter((period) => period.kind === "PERIOD").length,
                        })}
                      </Badge>
                      <span className="sr-only">{` ${stretchSummary(teacher)}`}</span>
                    </div>
                  ) : null}
                </th>
                {columns.map((subject) => {
                  const cell = cellValue(teacher, subject.id, unit, formatPercent);
                  const groups = cell
                    ? groupsInSubject(requirements, teacher.userId, subject.id, groupName)
                    : [];
                  const tooltip = cell
                    ? `${t("cellLabel", { teacher: name, subject: subject.name, value: cell.text })}${
                        groups.length > 0 ? ` · ${t("cellGroups", { groups: groups.join(", ") })}` : ""
                      }`
                    : undefined;
                  return (
                    <td
                      key={subject.id}
                      className="border-l px-2 py-2 text-center tabular-nums"
                      title={tooltip}
                      aria-label={tooltip}
                    >
                      {cell ? (
                        <span className="font-medium text-foreground">{cell.text}</span>
                      ) : (
                        <span className="text-muted-foreground" aria-hidden="true">
                          —
                        </span>
                      )}
                    </td>
                  );
                })}
                <td className="xl:sticky xl:right-[32rem] xl:z-10 min-w-20 max-w-20 border-l bg-card px-2 py-2 text-right tabular-nums text-foreground">
                  {teacher.employment ? (
                    percentCell(teacher)
                  ) : (
                    <span className="text-xs text-muted-foreground">{t("noPost")}</span>
                  )}
                </td>
                <td className="xl:sticky xl:right-[27rem] xl:z-10 min-w-20 max-w-20 border-l bg-card px-2 py-2 text-right tabular-nums text-foreground">
                  {teacher.targetMinutesPerWeek ?? "—"}
                </td>
                <td className="xl:sticky xl:right-[21rem] xl:z-10 min-w-24 max-w-24 border-l bg-card px-2 py-2 text-right font-medium tabular-nums text-foreground">
                  {teaching(teacher)}
                </td>
                <td
                  className="xl:sticky xl:right-64 xl:z-10 min-w-20 max-w-20 border-l bg-card px-2 py-2 text-right tabular-nums text-foreground"
                  title={
                    duties(teacher).counted > 0
                      ? t("dutyCellCounted", { minutes: duties(teacher).counted })
                      : undefined
                  }
                >
                  {duties(teacher).all > 0 ? (
                    <>
                      {duties(teacher).all}
                      {duties(teacher).counted > 0 ? (
                        <span className="sr-only">
                          {` (${t("dutyCellCounted", { minutes: duties(teacher).counted })})`}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span className="text-muted-foreground" aria-hidden="true">
                      —
                    </span>
                  )}
                </td>
                <td className="xl:sticky xl:right-44 xl:z-10 min-w-20 max-w-20 border-l bg-card px-2 py-2 text-right tabular-nums text-foreground">
                  {balanceText(teacher)}
                </td>
                <td className="xl:sticky xl:right-0 xl:z-10 min-w-44 max-w-44 border-l bg-card px-3 py-2">
                  <LoadBar teacher={teacher} week={week} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
