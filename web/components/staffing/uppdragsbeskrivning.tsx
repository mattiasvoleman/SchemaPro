"use client";

import { useLocale, useTranslations } from "next-intl";
import { Printer } from "lucide-react";
import { isJudged } from "@/lib/period-view";
import { useFormatPercent } from "@/lib/staffing-view";
import { formatStamp, type VersionStamp } from "@/lib/employment-history-view";
import { periodOf, tickedBoxes, UPPDRAG_BOXES, type AssignmentPeriod } from "@/lib/uppdrag-view";
import { dutyPeriodLine, dutySlotsLine } from "@/lib/duty-lines";
import type { LoadModel, TeacherLoad } from "@/lib/teacher-load";
import type { TeacherDuty } from "@/lib/types";
import type { TeacherTravel } from "@/lib/staffing-travel";
import type { TeacherSupervision } from "@/lib/staffing-supervision";
import { TableScroll } from "@/components/ui/table-scroll";
import { AnnualCard } from "@/components/staffing/annual-card";
import { Button } from "@/components/ui/button";

export interface UppdragsbeskrivningProps {
  yearName: string;
  schoolName: string;
  teacherName: string;
  /** The teacher's row of GET /staffing/load — the one source of every figure. */
  load: TeacherLoad;
  loadModel: LoadModel;
  /** Restid between the school's sites (travelOf); null at a school with no travel figure. */
  travel?: TeacherTravel | null;
  /** The teacher's passes in the rastvaktsschema (supervisionOf); null without one. */
  supervision?: TeacherSupervision | null;
  /** The teacher's own uppdrag for the year. */
  duties: readonly TeacherDuty[];
  subjectName: (id: string) => string | null;
  groupName: (id: string) => string | null;
  /**
   * The newest version of post and uppdrag (TeacherEmploymentLogs); null only
   * when the history was READ and holds none; "loading" / "unreadable" while
   * the read is in flight or after it failed (versionStampOf). Its number is
   * null for a reader without HR-läs, who is handed none: the stamp then
   * names the date of the newest change it shows.
   */
  version: VersionStamp;
  timeZone: string;
  /** Today in the school's zone, yyyy-mm-dd. */
  printedOn: string;
}

/**
 * Uppdragsbeskrivning (staffing Fas 3): one teacher's tjänst for one läsår,
 * on paper, in the SHAPE of a Swedish municipal uppdragsbeskrivning — the
 * reference is Göteborgs Stad's "Uppdragsbeskrivning med bilaga, lärare med
 * ferietjänst" (rev. 2024-03-18): a header with tjänstgöringsgrad, rektor
 * and arbetslag; undervisning per ämne, grupp and period; övriga uppdrag as
 * boxes; årsarbetstid; signatures. The shape, not the document: the page
 * says the school's own template applies.
 *
 * Presentational: both routes (the admin's from the drawer, the teacher's
 * own from Min tjänst) read their data and hand it here, so the two cannot
 * print different things for one tjänst. Every number is the gateway's —
 * the load row's assignments, annual and target — so the paper and the
 * screen agree, and every agreement figure is labelled the school's setting.
 *
 * THE VERSION STAMP. The footer cites "Tjänst och uppdrag: version N (datum)"
 * from the teacher's history: the newest version of post AND uppdrag, since a
 * protokoll that cites the post without its uppdrag cites half the tjänst —
 * which is why it is not employment.updatedAt. It says what it proves and no
 * more: the teaching table comes from the timplansposter, which the history
 * does not log, so the stamp names the undervisning as the tjänstefördelning
 * on the day printed. While the history is still being read, Skriv ut waits;
 * a history that could not be read is said so, never as "no version". A
 * teacher's rastvaktspass are versioned by nothing either, and move the
 * uppdrag hours (the Rastvakt uppdrag is then their ram): where they have
 * any, the stamp says the rastvakt is the rastvaktsschema's on the day
 * printed, and Övriga uppdrag states the passes.
 *
 * PRINT. Tailwind's print: variants; the app shell's sidebar and header are
 * print:hidden, the page is A4 with 15 mm margins (globals.css), sections
 * do not break inside, and the Skriv ut button itself is not printed.
 */
export function Uppdragsbeskrivning({
  yearName,
  schoolName,
  teacherName,
  load,
  loadModel,
  travel = null,
  supervision = null,
  duties,
  subjectName,
  groupName,
  version,
  timeZone,
  printedOn,
}: UppdragsbeskrivningProps) {
  const t = useTranslations("uppdrag");
  const tStaffing = useTranslations("staffing");
  const tAreas = useTranslations("adminAreas");
  const tDays = useTranslations("days");
  const formatPercent = useFormatPercent();
  const locale = useLocale();
  const employment = load.employment;
  const assignments = load.assignments ?? [];
  // Under FACTOR the load row's minutes and hours are räknad tid (lesson time
  // × the subject's factor). The paper says so on every such figure and
  // prints the undervisningstid itself beside it, so a protokoll citing it
  // cannot read charged minutes as minutes taught. MINUTES: one column, as
  // before — the two figures are the same.
  const factor = loadModel === "FACTOR";
  const timeTotal = assignments.reduce((sum, row) => sum + row.timeMinutesPerWeek, 0);
  const ticked = tickedBoxes(duties);
  // Passes in the rastvaktsschema: an uppdrag of their own beside the list,
  // the Rastvakt uppdrag their ram, and nothing the history versions.
  const passes = supervision && supervision.shiftCount > 0 ? supervision : null;
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" });
  const dayOf = (value: string) => day.format(new Date(`${value}T00:00:00Z`));

  const periodText = (period: AssignmentPeriod) => {
    switch (period.kind) {
      case "year":
        return t("periodYear");
      case "odd":
        return t("periodOdd");
      case "even":
        return t("periodEven");
      default: {
        const range = `${period.from ? dayOf(period.from) : t("periodStart")} – ${
          period.to ? dayOf(period.to) : t("periodEnd")
        }`;
        return period.recurrence === "ALL"
          ? range
          : `${range} (${period.recurrence === "ODD" ? t("periodOdd") : t("periodEven")})`;
      }
    }
  };

  // A post that changes during the year (20261022120000): the header states
  // it as it is on the läsår's first day — the first stretch's figures — and
  // says so; each stretch is printed with the target below.
  const periods = load.periods ?? [];
  const atStart = periods[0] ?? null;
  const header: { label: string; value: string }[] = [
    { label: t("year"), value: yearName },
    { label: t("name"), value: teacherName },
    { label: t("school"), value: schoolName },
    { label: t("signature"), value: employment?.signature ?? "—" },
    {
      label: atStart ? t("employmentPercentAtStart") : t("employmentPercent"),
      value: employment
        ? (atStart ?? employment).employmentPercent === null
          ? tAreas("hrHidden")
          : `${formatPercent((atStart ?? employment).employmentPercent!)} %`
        : t("noPost"),
    },
    {
      label: atStart ? t("reductionPercentAtStart") : t("reductionPercent"),
      value: employment
        ? (atStart ?? employment).reductionPercent === null
          ? tAreas("hrHidden")
          : `${formatPercent((atStart ?? employment).reductionPercent!)} %`
        : "—",
    },
    {
      label: t("contractKind"),
      value: employment ? tStaffing(`contract${employment.contractKind}`) : "—",
    },
  ];

  return (
    <article className="mx-auto max-w-3xl space-y-5 text-sm print:max-w-none print:space-y-4 print:text-[11pt]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
          <p className="text-muted-foreground print:text-foreground">
            {t("subtitle", { name: teacherName, year: yearName })}
          </p>
        </div>
        <Button
          variant="outline"
          className="print:hidden"
          disabled={version === "loading"}
          onClick={() => window.print()}
        >
          <Printer />
          {t("print")}
        </Button>
      </div>

      <section className="break-inside-avoid rounded-lg border p-4" aria-labelledby="uppdrag-header">
        <h2 id="uppdrag-header" className="sr-only">
          {t("headerTitle")}
        </h2>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2 print:grid-cols-2">
          {header.map((row) => (
            <div key={row.label} className="flex justify-between gap-3 border-b border-dashed py-1">
              <dt className="text-muted-foreground print:text-foreground">{row.label}</dt>
              <dd className="text-right font-medium">{row.value}</dd>
            </div>
          ))}
          {/* Not in SchemaPro: written by hand on the printed page. */}
          <div className="flex justify-between gap-3 border-b border-dashed py-1">
            <dt className="text-muted-foreground print:text-foreground">{t("rektor")}</dt>
            <dd className="min-w-32 border-b" aria-label={t("toFillIn")} />
          </div>
          <div className="flex justify-between gap-3 border-b border-dashed py-1">
            <dt className="text-muted-foreground print:text-foreground">{t("arbetslag")}</dt>
            <dd className="min-w-32 border-b" aria-label={t("toFillIn")} />
          </div>
        </dl>
      </section>

      <section className="break-inside-avoid space-y-2" aria-labelledby="uppdrag-teaching">
        <h2 id="uppdrag-teaching" className="text-lg font-semibold">
          {t("teachingTitle")}
        </h2>
        {assignments.length === 0 ? (
          <p>{t("noTeaching")}</p>
        ) : (
          <TableScroll label={t("teachingCaption")} className="print:overflow-visible">
            <table className="w-full border-collapse">
              <caption className="sr-only">{t("teachingCaption")}</caption>
              <thead>
                <tr className="border-b text-left">
                  <th scope="col" className="py-1 pr-2 font-medium">
                    {t("subject")}
                  </th>
                  <th scope="col" className="py-1 pr-2 font-medium">
                    {t("group")}
                  </th>
                  <th scope="col" className="py-1 pr-2 font-medium">
                    {t("period")}
                  </th>
                  {factor ? (
                    <th scope="col" className="py-1 pr-2 text-right font-medium">
                      {t("minutesTime")}
                    </th>
                  ) : null}
                  <th scope="col" className="py-1 pr-2 text-right font-medium">
                    {factor ? t("minutesFactor") : t("minutes")}
                  </th>
                  <th scope="col" className="py-1 text-right font-medium">
                    {factor ? t("hoursPerYearFactor") : t("hoursPerYear")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {assignments.map((row) => (
                  <tr key={`${row.requirementId}-${row.role}`} className="border-b border-dashed">
                    <td className="py-1 pr-2">
                      {row.subjectName}
                      {row.role === "CO_TEACHER" ? ` (${t("coTeacher")})` : ""}
                    </td>
                    <td className="py-1 pr-2">{row.groupName}</td>
                    <td className="py-1 pr-2">{periodText(periodOf(row))}</td>
                    {factor ? (
                      <td className="py-1 pr-2 text-right tabular-nums">{formatPercent(row.timeMinutesPerWeek)}</td>
                    ) : null}
                    <td className="py-1 pr-2 text-right tabular-nums">{formatPercent(row.minutesPerWeek)}</td>
                    <td className="py-1 text-right tabular-nums">{formatPercent(row.hoursPerYear)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-medium">
                  <th scope="row" colSpan={3} className="py-1 pr-2 text-left">
                    {t("total")}
                  </th>
                  {factor ? (
                    <td className="py-1 pr-2 text-right tabular-nums">{formatPercent(timeTotal)}</td>
                  ) : null}
                  <td className="py-1 pr-2 text-right tabular-nums">{load.assignedMinutesPerWeek}</td>
                  <td className="py-1 text-right tabular-nums">
                    {formatPercent(load.annual.assignedHoursPerYear)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </TableScroll>
        )}
        <p className="text-muted-foreground print:text-foreground">
          {t(factor ? "peakFactor" : "peak", { minutes: load.peakMinutesPerWeek })}
        </p>
        {factor ? <p className="text-muted-foreground print:text-foreground">{t("factorNote")}</p> : null}
      </section>

      <section className="break-inside-avoid space-y-2" aria-labelledby="uppdrag-duties">
        <h2 id="uppdrag-duties" className="text-lg font-semibold">
          {t("dutiesTitle")}
        </h2>
        <ul className="flex flex-wrap gap-x-5 gap-y-1">
          {UPPDRAG_BOXES.map((box) => (
            <li key={box} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                readOnly
                tabIndex={-1}
                checked={ticked.has(box)}
                aria-label={t(`box.${box}`)}
                className="size-4 accent-foreground"
              />
              <span aria-hidden="true">{t(`box.${box}`)}</span>
            </li>
          ))}
        </ul>
        {duties.length === 0 && !passes ? (
          <p>{t("noDuties")}</p>
        ) : duties.length === 0 ? null : (
          <ul className="divide-y divide-dashed">
            {duties.map((duty) => {
              const about = [
                duty.subjectId ? subjectName(duty.subjectId) : null,
                duty.studentGroupId ? groupName(duty.studentGroupId) : null,
              ].filter((part): part is string => part !== null);
              return (
                <li key={duty.id} className="flex flex-wrap justify-between gap-2 py-1">
                  <span>
                    <span className="font-medium">{duty.label}</span> · {tStaffing(`dutyKind${duty.kind}`)}
                    {about.length > 0 ? ` · ${about.join(" · ")}` : ""}
                    {passes && duty.kind === "RASTVAKT" ? ` · ${t("dutyRam")}` : ""}
                    {/* The dates and times a protokoll has to state: a
                        mentorskap until the jullov is not the year's. */}
                    {dutyPeriodLine(tStaffing, duty) ? (
                      <span className="block text-muted-foreground">{dutyPeriodLine(tStaffing, duty)}</span>
                    ) : null}
                    {dutySlotsLine(tStaffing, tDays, duty.slots) ? (
                      <span className="block text-muted-foreground">{dutySlotsLine(tStaffing, tDays, duty.slots)}</span>
                    ) : null}
                  </span>
                  <span className="tabular-nums">
                    {duty.countsAsTeaching
                      ? tStaffing("dutyMinutesCounted", { minutes: duty.minutesPerWeek })
                      : tStaffing("dutyMinutes", { minutes: duty.minutesPerWeek })}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {passes ? <p>{t("supervisionLine", { shifts: passes.shiftCount, minutes: passes.minutesPerWeek })}</p> : null}
      </section>

      <AnnualCard annual={load.annual} loadModel={loadModel} headingLevel="h2" travel={travel} supervision={supervision} />

      <section className="break-inside-avoid space-y-1" aria-labelledby="uppdrag-target">
        <h2 id="uppdrag-target" className="text-lg font-semibold">
          {t("targetTitle")}
        </h2>
        {load.targetMinutesPerWeek === null ? (
          <p>{t("noTarget", { counted: load.countedMinutesPerWeek })}</p>
        ) : (
          <p>
            {t("target", {
              target: load.targetMinutesPerWeek,
              counted: load.countedMinutesPerWeek,
              balance: load.balanceMinutesPerWeek ?? 0,
            })}
          </p>
        )}
        {periods.length > 0 ? (
          <>
            {/* "Målet ovan är ett snitt" only where there is a target above. */}
            <p>{load.targetMinutesPerWeek === null ? t("postPeriodsIntroNoTarget") : t("postPeriodsIntro")}</p>
            <TableScroll label={t("postPeriodsCaption")} className="print:overflow-visible">
              <table className="w-full border-collapse">
                <caption className="sr-only">{t("postPeriodsCaption")}</caption>
                <thead>
                  <tr className="border-b text-left">
                    <th scope="col" className="py-1 pr-2 font-medium">
                      {t("period")}
                    </th>
                    <th scope="col" className="py-1 pr-2 text-right font-medium">
                      {t("employmentPercent")}
                    </th>
                    <th scope="col" className="py-1 pr-2 text-right font-medium">
                      {t("reductionPercent")}
                    </th>
                    <th scope="col" className="py-1 pr-2 text-right font-medium">
                      {t("postPeriodTarget")}
                    </th>
                    <th scope="col" className="py-1 pr-2 text-right font-medium">
                      {t("postPeriodCounted")}
                    </th>
                    <th scope="col" className="py-1 font-medium">
                      {t("postPeriodStatus")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {periods.map((period) => (
                    <tr key={`${period.kind}-${period.from}`} className="border-b border-dashed align-top">
                      <th scope="row" className="py-1 pr-2 text-left font-normal">
                        {`${dayOf(period.from)} – ${dayOf(period.to)}`}
                      </th>
                      <td className="py-1 pr-2 text-right tabular-nums">{`${formatPercent(period.employmentPercent)} %`}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{`${formatPercent(period.reductionPercent)} %`}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{period.targetMinutesPerWeek ?? "—"}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">
                        {isJudged(period) ? period.countedMinutesPerWeek : "—"}
                      </td>
                      <td className="py-1">
                        {/* A stretch with no taught week has no verdict to print. */}
                        {isJudged(period)
                          ? tStaffing(`status${period.status}`)
                          : period.effectiveFrom === null
                            ? tStaffing("periodNoWeek")
                            : tStaffing("periodNoTeachingWeek")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </>
        ) : null}
      </section>

      <footer className="break-inside-avoid space-y-6 border-t pt-3">
        <p className="text-xs text-muted-foreground print:text-foreground">
          {version === "loading"
            ? t("stampLoading", { printed: printedOn })
            : version === "unreadable"
              ? t("stampUnreadable", { printed: printedOn })
              : version
                ? version.version === null
                  ? t("stampNoNumber", { printed: printedOn, date: formatStamp(version.createdAt, timeZone) })
                  : t("stamp", {
                      printed: printedOn,
                      version: version.version,
                      date: formatStamp(version.createdAt, timeZone),
                    })
                : t("stampNoVersion", { printed: printedOn })}
          {/* The passes change the hours above and write no version: the
              stamp says they are the schedule's on the day printed. */}
          {passes && version !== "loading" ? ` · ${t("stampSupervision")}` : null}
        </p>
        <div className="grid grid-cols-3 gap-6">
          {(["signRektor", "signTeacher", "signDate"] as const).map((key) => (
            <div key={key} className="border-t border-foreground pt-1 text-xs">
              {t(key)}
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground print:text-foreground">{t("disclaimer")}</p>
      </footer>
    </article>
  );
}
