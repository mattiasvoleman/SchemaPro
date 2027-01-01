"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useLocale, useTranslations } from "next-intl";
import type { LeaveDecisionDocument } from "./decision-document";

/*
 * One decision about a leave request on one A4 (K6b), saved or printed from the browser's print. It waits in a portal
 * under <body> that the screen never shows (globals.css, .print-sheet-root); the button puts `printing-sheet` on <html>
 * until the print is done, and then the page is the sheet alone. It says when it is on the page, so that the dialog
 * opens on the sheet and not on an empty frame.
 */
export function DecisionSheet({ decision, onReady }: { decision: LeaveDecisionDocument; onReady: () => void }) {
  const t = useTranslations("leaveDecision");
  const locale = useLocale();
  const tag = locale === "en" ? "en-GB" : "sv-SE";
  // Once per sheet: React's development mode mounts an effect twice, and a second print dialog would be the reader's to dismiss.
  const told = useRef(false);
  useEffect(() => {
    if (told.current) return;
    told.current = true;
    onReady();
  }, [onReady]);

  // A leave's days are calendar days, read at UTC midnight so no time zone moves them.
  const day = new Intl.DateTimeFormat(tag, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const instant = new Intl.DateTimeFormat(tag, { day: "numeric", month: "long", year: "numeric" });
  const from = new Date(`${decision.startDate}T00:00:00.000Z`);
  const to = new Date(`${decision.endDate}T00:00:00.000Z`);
  const period = from.getTime() === to.getTime() ? day.format(from) : day.formatRange(from, to);
  const role = decision.decidedAs === "MENTOR" ? t("roleMENTOR") : decision.decidedAs === "ADMIN" ? t("roleADMIN") : t("roleSchool");
  const decider = decision.deciderName ? t("deciderNamed", { name: decision.deciderName, role }) : role;

  const rows: Array<[string, string]> = [
    [t("pupil"), decision.className ? t("pupilClass", { name: decision.pupil, className: decision.className }) : decision.pupil],
    [t("period"), decision.schoolDays === null ? period : t("periodDays", { period, count: decision.schoolDays })],
    [t("decidedBy"), decider],
    ...(decision.decidedAt ? ([[t("decidedOn"), instant.format(new Date(decision.decidedAt))]] as Array<[string, string]>) : []),
    [t("requestedOn"), instant.format(new Date(decision.requestedAt))],
    ...(decision.requesterRemoved || decision.requestedBy
      ? ([[t("requestedBy"), decision.requesterRemoved ? t("requesterRemoved") : decision.requestedBy]] as Array<[string, string]>)
      : []),
  ];

  return createPortal(
    <div className="print-sheet-root">
      <article className="mx-auto max-w-[180mm] text-[11pt] leading-relaxed text-black">
        <p className="text-sm [overflow-wrap:anywhere]">{decision.school}</p>
        <h1 className="text-[18pt] font-semibold">{t("title")}</h1>
        <p className="mt-2 text-[13pt] font-semibold">{t(`outcome${decision.status}`)}</p>
        <dl className="mt-4 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1">
          {rows.map(([term, value]) => (
            <div key={term} className="contents">
              <dt className="text-[9pt] uppercase tracking-wide">{term}</dt>
              <dd className="[overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
        {decision.note ? (
          <section className="mt-4">
            <h2 className="text-[11pt] font-semibold">{t("note")}</h2>
            <p className="whitespace-pre-wrap break-words">{decision.note}</p>
          </section>
        ) : null}
        <section className="mt-4">
          <h2 className="text-[11pt] font-semibold">{t("reason")}</h2>
          <p className="whitespace-pre-wrap break-words">{decision.reason}</p>
        </section>
        <p className="mt-10 text-[9pt]">{t("printedFrom", { date: instant.format(new Date()) })}</p>
      </article>
    </div>,
    document.body,
  );
}
