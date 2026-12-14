"use client";

import { useTranslations } from "next-intl";
import { useFormatPercent } from "@/lib/staffing-view";
import type { LoadModel, TeacherLoad } from "@/lib/teacher-load";
import type { TeacherTravel } from "@/lib/staffing-travel";
import type { TeacherSupervision } from "@/lib/staffing-supervision";
import { SectionCard } from "@/components/ui/section-card";

export interface AnnualCardProps {
  annual: TeacherLoad["annual"];
  /** Under FACTOR the teaching hours are räknad tid, and the label says so. */
  loadModel: LoadModel;
  /**
   * Where the settings live, for an admin who can change them. A teacher's own
   * page leaves it out: "skolans inställningar" without a path they cannot open.
   */
  showSettingsPath?: boolean;
  /** "h2" on a page of its own, "h3" inside the drawer's cards. */
  headingLevel?: "h2" | "h3";
  /**
   * The teacher's restid between the school's sites (travelOf): arbetstid
   * beside the teaching and the uppdrag. Null at a school with no travel
   * figure, which sees no row for it.
   */
  travel?: TeacherTravel | null;
  /**
   * The teacher's passes in the rastvaktsschema (supervisionOf): already in
   * the uppdrag above, stated as their part of it, and the ram their
   * Rastvakt uppdrag set. Null for a teacher with no pass.
   */
  supervision?: TeacherSupervision | null;
}

/**
 * Årsarbetstid (staffing Fas 3): a teacher's year in hours beside the frame
 * the school has set.
 *
 * Every figure comes from GET /staffing/load's `annual`, which the gateway
 * computes from StaffingPolicy and the post — nothing here knows an
 * agreement's numbers. That is the point of the caption under every figure:
 * 1 360 reglerade timmar or 194 A-dagar are the SCHOOL'S settings (förvalda
 * efter Bilaga M), not a statement of the law, and a school with another
 * local agreement has changed them on the settings card.
 *
 *   FERIE    undervisning, uppdrag, reglerad arbetstid, årsarbetstid, övrig
 *            arbetstid (årsarbetstid − reglerad), A-dagar unscaled, and the
 *            teaching as a share of the regulated hours;
 *   SEMESTER the week the school has set for a full semestertjänst, scaled by
 *            the post — a semestertjänst has no reglerad/oreglerad split;
 *   no post  teaching and uppdrag only: every other figure is the post's.
 *
 * A-dagar are shown as the school's setting and NOT scaled by the post:
 * whether a part-time ferietjänst has fewer A-dagar is the school's call, and
 * a figure computed on a guess would be the page answering it.
 */
export function AnnualCard({
  annual,
  loadModel,
  showSettingsPath = false,
  headingLevel = "h3",
  travel = null,
  supervision = null,
}: AnnualCardProps) {
  const t = useTranslations("staffing.annual");
  const formatPercent = useFormatPercent();
  const hours = (value: number) => t("hours", { hours: formatPercent(value) });
  const rows: { label: string; value: string }[] = [
    {
      label: loadModel === "FACTOR" ? t("teachingHoursFactor") : t("teachingHours"),
      value: hours(annual.assignedHoursPerYear),
    },
    { label: t("dutyHours"), value: hours(annual.dutyHoursPerYear) },
  ];
  if (supervision) {
    rows.push({
      label: t("supervisionHours"),
      value: t("supervisionValue", { hours: formatPercent(supervision.hoursPerYear), minutes: supervision.minutesPerWeek }),
    });
  }
  if (travel) {
    rows.push({
      label: t("travelHours"),
      value: t("travelValue", { hours: formatPercent(travel.hoursPerYear), minutes: travel.minutesPerWeek }),
    });
  }
  if (annual.contractKind === "FERIE") {
    if (annual.regulatedHoursPerYear !== null) {
      rows.push({ label: t("regulated"), value: hours(annual.regulatedHoursPerYear) });
    }
    if (annual.annualHours !== null) {
      rows.push({ label: t("annualHours"), value: hours(annual.annualHours) });
    }
    if (annual.unregulatedHoursPerYear !== null) {
      rows.push({ label: t("unregulated"), value: hours(annual.unregulatedHoursPerYear) });
    }
    rows.push({ label: t("workDays"), value: String(annual.workDaysPerYear) });
    if (annual.percentOfRegulated !== null) {
      rows.push({
        label: loadModel === "FACTOR" ? t("percentOfRegulatedFactor") : t("percentOfRegulated"),
        value: `${formatPercent(annual.percentOfRegulated)} %`,
      });
    }
  }
  rows.push({ label: t("teachingWeeks"), value: formatPercent(annual.teachingWeeksPerYear) });

  return (
    // The app's section card, so its heading is the same size as the cards
    // around it (h2 text-base on a page, h3 text-sm in the drawer).
    <SectionCard
      id="annual-card"
      headingLevel={headingLevel === "h2" ? 2 : 3}
      title={t("title")}
      className="break-inside-avoid"
    >
      {annual.contractKind === "SEMESTER" && annual.semesterHoursPerWeek !== null ? (
        <p className="text-sm">
          {t("semesterWeekly", { hours: formatPercent(annual.semesterHoursPerWeek) })}
        </p>
      ) : null}
      {annual.contractKind === null ? <p className="text-sm">{t("noPost")}</p> : null}
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        {rows.map((row) => (
          <div key={row.label} className="contents">
            <dt>{row.label}</dt>
            <dd className="text-right tabular-nums">{row.value}</dd>
          </div>
        ))}
      </dl>
      {supervision && supervision.ramMinutesPerWeek !== null ? (
        <p className="text-xs text-muted-foreground">
          {t("supervisionRam", { ram: supervision.ramMinutesPerWeek, counted: supervision.ramCountedMinutesPerWeek })}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {showSettingsPath ? t("captionAdmin") : t("caption")}
      </p>
    </SectionCard>
  );
}
