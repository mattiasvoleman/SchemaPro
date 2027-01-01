"use client";

import { useTranslations } from "next-intl";
import type { LeaveInboxRequest } from "@/lib/leave-queries";
import { isDecided } from "./decision-document";
import { DecisionPrintButton } from "./decision-print-button";

/**
 * Rektor's own "Spara beslutet" on a decided request (K6b). The mentor's list has none: a mentor does not read the
 * school's marks of protected identity, which the school's print asks, and rektor can save any decision.
 */
export function SchoolDecisionButton({ request, school, period }: { request: LeaveInboxRequest; school: string; period: string }) {
  const t = useTranslations("leaveDecision");
  if (!isDecided(request.status)) return null;
  return (
    <DecisionPrintButton
      named={t("saveNamed", { name: request.student.name, period })}
      markedCheck={request.studentId}
      decision={{
        school,
        pupil: request.student.name,
        className: request.student.className,
        startDate: request.startDate,
        endDate: request.endDate,
        schoolDays: request.schoolDays,
        status: request.status,
        decidedAs: request.decidedAs,
        deciderName: request.decidedByName,
        decidedAt: request.decidedAt,
        note: request.decisionNote,
        reason: request.reason,
        requestedBy: request.requestedBy,
        requesterRemoved: request.requestedById === null,
        requestedAt: request.createdAt,
      }}
    />
  );
}
