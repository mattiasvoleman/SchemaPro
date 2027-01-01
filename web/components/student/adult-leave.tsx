"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { LeavePolicyFields, LeaveRowExtras } from "@/components/guardian/leave-extras";
import { PurgedNotice } from "@/components/retention/purged-notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { FormField } from "@/components/ui/form-field";
import { LoadError } from "@/components/ui/load-error";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useLeaveRequestActions, useLeaveRequests, useRereadLeaveRequests } from "@/lib/guardian-queries";
import { lastLeaveDay, leaveRequestError, lostLeaveAnswer } from "@/lib/leave-errors";
import { EMPTY_CONTACT, contactFields, contactProblem, hasLeaveExtras, policyAsks } from "@/lib/leave-policy";
import { useLeavePolicy } from "@/lib/leave-policy-queries";
import { schoolToday } from "@/lib/scope-assessment-form";
import { LEAVE_STATUS_VARIANT } from "@/lib/status-variants";
import type { LeaveContact, School } from "@/lib/types";
import { toDateString } from "@/lib/utils";

/*
 * A pupil of age applies for their own leave (K6b): the same form and the same list as the guardian's page, about the
 * signed-in pupil alone. The page draws this only for a pupil of age (profile.ofAge, the database's own yes or no),
 * and the gateway and the database ask the same; fetched with lazy(), so no other pupil downloads it.
 */
export function AdultPupilLeave({ pupilId, name, school }: { pupilId: string; name: string; school: School | null }) {
  const t = useTranslations("guardian");
  const tPupil = useTranslations("pupilLeave");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const leavesQuery = useLeaveRequests();
  const rereadLeaves = useRereadLeaveRequests();
  const policy = useLeavePolicy().data;
  const { request } = useLeaveRequestActions();

  const today = school ? schoolToday(school.timezone) : toDateString(new Date());
  const [start, setStart] = useState<string | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [contact, setContact] = useState<LeaveContact>(EMPTY_CONTACT);
  // The list is being read to say what became of a request that got no answer: the button stays busy until it has.
  const [checking, setChecking] = useState(false);
  const from = start ?? today;
  const to = end ?? today;
  // A pupil of age asks no guardian, so what the school asks of the form leaves that out.
  const asks = policy ? { ...policy, requireAllGuardians: false } : undefined;
  const contactAsk = policy?.contact ?? "OFF";
  const contactIssue = contactProblem(contactAsk, contact);

  // A leave's span is dates, not instants: read on the UTC noon of the day so no timezone moves them.
  const span = useMemo(
    () => new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
    [locale],
  );
  const noon = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00Z`);
  const spanText = (first: string, last: string) =>
    first.slice(0, 10) === last.slice(0, 10) ? span.format(noon(first)) : span.formatRange(noon(first), noon(last));

  const send = async () => {
    if (reason.trim().length < 3 || contactIssue !== null) return;
    const sent = { studentId: pupilId, startDate: from, endDate: to, reason: reason.trim(), ...contactFields(contactAsk, contact) };
    const empty = () => {
      setReason("");
      setContact(EMPTY_CONTACT);
    };
    try {
      await request.mutateAsync(sent);
      toast.success(t("leaveSubmitted"));
      empty();
    } catch (error) {
      setChecking(true);
      const lost = await lostLeaveAnswer(error, sent, pupilId, () => rereadLeaves(() => leavesQuery.refetch()));
      setChecking(false);
      if (lost === "arrived") {
        toast.success(t("leaveArrived"));
        empty();
        return;
      }
      if (lost !== null) {
        toast.error(t(lost === "notListed" ? "leaveNotListed" : "leaveNoAnswer"));
        return;
      }
      toast.error(
        leaveRequestError(error, {
          tooLong: (days) => t("leaveTooLong", { days }),
          endsBeforeStart: t("leaveEndsBeforeStart"),
          fallback: tCommon,
          tooLate: (days) => t("leaveTooLate", { days }),
          contactRequired: t("leaveContactRequired"),
          contactIncomplete: t("leaveContactIncomplete"),
          notOfAge: tPupil("notOfAge"),
        }),
      );
    }
  };

  const leaves = (leavesQuery.data ?? []).filter((leave) => leave.studentId === pupilId);

  return (
    <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
      <SectionCard id="own-leave-request" title={t("leaveTitle")} description={tPupil("body")}>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
            <FormField id="own-leave-start" label={t("from")}>
              <DateField label={t("from")} id="own-leave-start" min={today} value={from} onChange={setStart} />
            </FormField>
            <FormField id="own-leave-end" label={t("to")}>
              <DateField label={t("to")} id="own-leave-end" min={from} max={lastLeaveDay(from)} value={to} onChange={setEnd} />
            </FormField>
          </div>
          {policyAsks(asks) ? <LeavePolicyFields policy={asks} contact={contact} problem={contactIssue} onChange={setContact} /> : null}
          <FormField id="own-leave-reason" label={t("reason")}>
            <Textarea rows={3} value={reason} onChange={(event) => setReason(event.target.value)} />
          </FormField>
          <Button className="w-full" onClick={() => void send()} disabled={request.isPending || checking || reason.trim().length < 3 || contactIssue !== null}>
            {request.isPending || checking ? (
              <>
                <Loader2 className="animate-spin" aria-hidden="true" />
                {t("sending")}
              </>
            ) : (
              <>
                <Send aria-hidden="true" />
                {t("leaveSubmit")}
              </>
            )}
          </Button>
        </div>
      </SectionCard>

      <SectionCard id="own-leave-requests" title={t("leavesTitle")}>
        {leavesQuery.isLoading ? (
          <div aria-busy="true">
            <Skeleton className="h-16 w-full" />
          </div>
        ) : leavesQuery.isError ? (
          <LoadError variant="inline" title={t("leavesLoadFailed")} hint={t("listsLoadFailedHint")} />
        ) : leaves.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("leavesEmpty")}</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {leaves.map((leave) => (
              <li key={leave.id} className="space-y-1 px-3 py-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium tabular-nums">{spanText(leave.startDate, leave.endDate)}</span>
                  <Badge variant={LEAVE_STATUS_VARIANT[leave.status]}>{t(`status${leave.status}`)}</Badge>
                </div>
                <p className="truncate text-muted-foreground">{leave.reason}</p>
                {leave.status !== "PENDING" && leave.decidedAs ? (
                  <p className="text-xs text-muted-foreground">{t(leave.decidedAs === "MENTOR" ? "decidedByMentor" : "decidedByRektor")}</p>
                ) : null}
                {leave.decisionNote ? (
                  <p className="text-xs text-muted-foreground">
                    {t("decisionNote")}: {leave.decisionNote}
                  </p>
                ) : null}
                {/* Every request listed here is the pupil's own, also one a guardian filed before the day: theirs to take back. */}
                {leave.status === "PENDING" || hasLeaveExtras(leave) ? (
                  <LeaveRowExtras
                    leave={leave}
                    name={name}
                    span={spanText(leave.startDate, leave.endDate)}
                    mayWithdraw
                    own
                    school={school?.name ?? ""}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <PurgedNotice kind="LEAVE_REQUESTS" />
      </SectionCard>
    </div>
  );
}
