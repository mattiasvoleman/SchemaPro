"use client";

import { lazy, Suspense, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, Send, Trash2, Users } from "lucide-react";
import { useProfile } from "@/components/profile-context";
import {
  useAbsenceReportActions,
  useAbsenceReports,
  useLeaveRequestActions,
  useLeaveRequests,
  useMyChildren,
  type GuardianChild,
} from "@/lib/guardian-queries";
import { lastLeaveDay, leaveRequestError } from "@/lib/leave-errors";
import { EMPTY_CONTACT, contactFields, contactProblem, hasLeaveExtras, policyAsks } from "@/lib/leave-policy";
import { useLeavePolicy } from "@/lib/leave-policy-queries";
import { LEAVE_STATUS_VARIANT } from "@/lib/status-variants";
import type { AbsenceReport, AbsenceReportType, LeaveContact, LeavePolicy, LeaveRequest, MySchool } from "@/lib/types";
import { toDateString } from "@/lib/utils";
import { nameAmong, wholeNameAmong } from "@/lib/child-name";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { DialogLoadBoundary } from "@/components/schedule/dialog-load-boundary";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { DateField } from "@/components/ui/date-field";
import { FormField } from "@/components/ui/form-field";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/ui/empty-state";
import { PurgedNotice } from "@/components/retention/purged-notice";
import { LoadError } from "@/components/ui/load-error";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { NativeSelect } from "@/components/ui/native-select";
import { ApiError } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";

const TYPES: AbsenceReportType[] = ["SICK", "APPOINTMENT", "OTHER"];

/*
 * "Undervisningstid" (timplan P4): each child's hours over their current
 * stadium, as the school published them. Fetched after the page with lazy()
 * — this route is in the core tier, and the card is not what the page is
 * for — and a chunk that does not arrive renders nothing: an optional card
 * must never take the absence report away.
 */
const TeachingTimeCard = lazy(() =>
  import("@/components/teaching-time-card").then(
    (module) => ({ default: module.TeachingTimeCard }),
    () => ({ default: () => null }),
  ),
);

/*
 * "Schema": each child's published week (elev- och vårdnadshavarytan). Lazy
 * for the same reason as the card above — the core tier's budget — and with
 * the same fallback: the absence report must not depend on a chunk arriving.
 * The card, its hook and its mappers all ride in that chunk.
 */
const ChildSchedule = lazy(() =>
  import("@/components/guardian/child-schedule").then(
    (module) => ({ default: module.ChildSchedule }),
    () => ({ default: () => null }),
  ),
);

/*
 * "Kommande": each child's tests, hand-ins, homework and booked exams ahead. Lazy with the same fallback as the cards above.
 */
type FamilyComingProps = React.ComponentProps<typeof import("@/components/coming/family-coming-card").FamilyComingCard>;
const FamilyComing = lazy<React.ComponentType<FamilyComingProps>>(() =>
  import("@/components/coming/family-coming-card").then(
    (module) => ({ default: module.FamilyComingCard }),
    () => ({ default: () => null }),
  ),
);

/*
 * Flera skolor per inloggning: the children at the guardian's other schools,
 * with the button that switches there. Only a guardian with another school
 * fetches it, and a chunk that does not arrive renders nothing: the
 * children at this school are what the page is for.
 */
const OtherSchools = lazy<React.ComponentType<{ schools: MySchool[] }>>(() =>
  import("@/components/guardian/other-schools").then(
    (module) => ({ default: module.OtherSchools }),
    () => ({ default: () => null }),
  ),
);

/*
 * Ledighetspolicy (K4): the form's part that the school's choices add (the
 * minimum, the request for consent, the contact) and the list's (the contact,
 * where the guardians' consent stands, the question to a guardian the school
 * waits for). One chunk, fetched when the policy or a request asks for it: a
 * school that has chosen nothing, every school as delivered, downloads none of
 * it. A chunk that does not arrive renders nothing, as above.
 */
const LeavePolicyFields = lazy<
  React.ComponentType<{
    policy: LeavePolicy;
    contact: LeaveContact;
    problem: ReturnType<typeof contactProblem>;
    onChange: (contact: LeaveContact) => void;
  }>
>(() =>
  import("@/components/guardian/leave-extras").then(
    (module) => ({ default: module.LeavePolicyFields }),
    () => ({ default: () => null }),
  ),
);
const LeaveRowExtras = lazy<React.ComponentType<{ leave: LeaveRequest; name: string; pupil?: string; span: string; mayWithdraw?: boolean; school?: string }>>(() =>
  import("@/components/guardian/leave-extras").then(
    (module) => ({ default: module.LeaveRowExtras }),
    () => ({ default: () => null }),
  ),
);

/*
 * The confirmation before a report is taken back, fetched on its first open:
 * /guardian is the heaviest route of its tier, and Radix Dialog is in none of
 * its chunks. A chunk that does not arrive is said in a toast, and the next
 * open fetches afresh.
 */
const lazyConfirmDialog = () =>
  lazy(() => import("@/components/ui/confirm-dialog").then((module) => ({ default: module.ConfirmDialog })));
let ConfirmDialog = lazyConfirmDialog();

/**
 * Today for a child: its school's day as the gateway said (schoolToday), the
 * browser's own only from a gateway that did not say one. The gateway holds a
 * report and a leave to the school's day, and a browser abroad is on another.
 */
function todayFor(child: GuardianChild | undefined): string {
  return child?.schoolToday ?? toDateString(new Date());
}

export default function GuardianPage() {
  const t = useTranslations("guardian");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const { profile, school, schools = [] } = useProfile();
  // The guardian's other schools, whose children the card below names.
  const otherSchools = schools.filter((one) => !one.current && one.role === "GUARDIAN");
  // Only a guardian is asked for children: the gateway answers the read for
  // a guardian alone, and refuses any other role that opens this page. That
  // role sees "no children", as it did when the read was PostgREST's and
  // came back empty, not a load failure.
  const { data: children, isLoading, isError, refetch: refetchChildren } = useMyChildren(
    profile.role === "GUARDIAN" ? profile.id : null,
  );
  const reportsQuery = useAbsenceReports();
  const leavesQuery = useLeaveRequests();
  const policyQuery = useLeavePolicy();
  const absenceActions = useAbsenceReportActions();
  const leaveActions = useLeaveRequestActions();
  const reports = reportsQuery.data ?? [];
  const leaves = leavesQuery.data ?? [];

  const [childId, setChildId] = useState<string>("");
  // The dates are null until the guardian picks one: the child's today.
  const [date, setDate] = useState<string | null>(null);
  // The last day of a report of several; null, or a day before the first, is the first day alone.
  const [until, setUntil] = useState<string | null>(null);
  const [fullDay, setFullDay] = useState(true);
  const [startTime, setStartTime] = useState("08:00");
  const [endTime, setEndTime] = useState("12:00");
  const [type, setType] = useState<AbsenceReportType>("SICK");
  const [note, setNote] = useState("");

  const [leaveChildId, setLeaveChildId] = useState<string>("");
  const [leaveStart, setLeaveStart] = useState<string | null>(null);
  const [leaveEnd, setLeaveEnd] = useState<string | null>(null);
  const [leaveReason, setLeaveReason] = useState("");
  const [leaveContact, setLeaveContact] = useState<LeaveContact>(EMPTY_CONTACT);

  // The report a confirmation is about stays set while the dialog closes, so
  // its title does not empty under the fade.
  const [deleting, setDeleting] = useState<AbsenceReport | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmUsed, setConfirmUsed] = useState(false);
  const [confirmLoad, setConfirmLoad] = useState(0);

  const childById = useMemo(
    () => new Map((children ?? []).map((child) => [child.id, child])),
    [children],
  );
  // The schedule's children: a pupil who has left is still a link, but the
  // gateway answers their week with 404, so the card would offer a child
  // (even by default) whose week can never load.
  const activeChildren = (children ?? []).filter((child) => child.isActive);
  const selectedChildId = childId || (children?.[0]?.id ?? "");
  // A child of age applies for their own leave (K6b): left out of the leave form, with a line that says why.
  const leaveChildren = (children ?? []).filter((child) => !child.ofAge);
  const ofAgeNames = (children ?? []).filter((child) => child.ofAge).map((child) => nameAmong(child, children ?? []));
  const selectedLeaveChildId = leaveChildren.some((child) => child.id === leaveChildId) ? leaveChildId : (leaveChildren[0]?.id ?? "");
  const reportToday = todayFor(childById.get(selectedChildId));
  const reportDate = date ?? reportToday;
  const reportUntil = until !== null && until > reportDate ? until : reportDate;
  const several = reportUntil > reportDate;
  const leaveToday = todayFor(childById.get(selectedLeaveChildId));
  const leaveFrom = leaveStart ?? leaveToday;
  const leaveTo = leaveEnd ?? leaveToday;

  const childName = (id: string) => {
    const child = childById.get(id);
    return child ? wholeNameAmong(child, children ?? []) : "—";
  };
  // On a saved decision: the name alone, without the class or the number the page tells two apart by.
  const savedName = (id: string) => {
    const child = childById.get(id);
    return child ? `${child.firstName} ${child.lastName}` : "—";
  };

  // A report's day and a leave's span are dates, not instants: written in the
  // reader's language, read on the UTC noon of that day so no timezone moves them.
  const dates = useMemo(() => {
    const tag = locale === "en" ? "en-GB" : "sv-SE";
    return {
      day: new Intl.DateTimeFormat(tag, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
      span: new Intl.DateTimeFormat(tag, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
    };
  }, [locale]);
  const noon = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00Z`);
  const dayText = (value: string) => dates.day.format(noon(value));
  const spanText = (from: string, to: string) =>
    from.slice(0, 10) === to.slice(0, 10)
      ? dates.span.format(noon(from))
      : dates.span.formatRange(noon(from), noon(to));

  const doReport = async () => {
    if (!selectedChildId) return;
    try {
      // Several days are whole days: the times are one date's.
      const written = await absenceActions.report.mutateAsync({
        studentId: selectedChildId,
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
      // The day turned while the page stood: the children are read again for their school's today and the form goes there,
      // so that whoever meant today sends again.
      if (error instanceof ApiError && error.code === "ABSENCE_REPORT_PAST" && (await refetchChildren()).isSuccess) {
        setDate(null);
        toast.error(t("passedDayReset"));
        return;
      }
      toast.error(apiErrorText(error, tCommon));
    }
  };

  // Ledighetspolicy: the contact the school asks for, and what keeps it from being sent. Off as delivered.
  const policy = policyQuery.data;
  const contactAsk = policy?.contact ?? "OFF";
  const contactIssue = contactProblem(contactAsk, leaveContact);

  const doRequestLeave = async () => {
    if (!selectedLeaveChildId || leaveReason.trim().length < 3 || contactIssue !== null) return;
    try {
      const sent = await leaveActions.request.mutateAsync({
        studentId: selectedLeaveChildId,
        startDate: leaveFrom,
        endDate: leaveTo,
        reason: leaveReason.trim(),
        ...contactFields(contactAsk, leaveContact),
      });
      toast.success(t(sent?.consentRequired ? "leaveSubmittedConsent" : "leaveSubmitted"));
      setLeaveReason("");
      setLeaveContact(EMPTY_CONTACT);
    } catch (error) {
      toast.error(
        leaveRequestError(error, {
          tooLong: (days) => t("leaveTooLong", { days }),
          endsBeforeStart: t("leaveEndsBeforeStart"),
          fallback: tCommon,
          tooLate: (days) => t("leaveTooLate", { days }),
          contactRequired: t("leaveContactRequired"),
          contactIncomplete: t("leaveContactIncomplete"),
          ofAge: t("leaveChildCameOfAge"),
        }),
      );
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

  const header = (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      {otherSchools.length > 0 ? (
        <Suspense fallback={null}>
          <OtherSchools schools={otherSchools} />
        </Suspense>
      ) : null}
    </>
  );

  if (isLoading) {
    return (
      <Page>
        {header}
        <div aria-busy="true">
          <Skeleton className="h-64 w-full" />
        </div>
      </Page>
    );
  }

  // Never "Inga barn kopplade" for a read that failed: a guardian would call
  // the school about a link that is there.
  if (isError) {
    return (
      <Page>
        {header}
        <LoadError title={t("loadFailed")} hint={t("loadFailedHint")} headingLevel={2} />
      </Page>
    );
  }

  if ((children ?? []).length === 0) {
    return (
      <Page>
        {header}
        <EmptyState
          icon={Users}
          title={t("noChildrenTitle")}
          description={t("noChildrenBody")}
          headingLevel={2}
        />
      </Page>
    );
  }

  const childOptions = (children ?? []).map((child) => (
    <option key={child.id} value={child.id}>
      {nameAmong(child, children ?? [])}
    </option>
  ));

  return (
    <Page>
      {header}

      {/* The guardian's own children only: the gateway answers a guardian
          for their linked children and refuses anyone else's with the same
          404 as an unknown id. Another role opening this page asks nothing. */}
      {profile.role === "GUARDIAN" && activeChildren.length > 0 ? (
        <Suspense fallback={null}>
          <ChildSchedule childList={activeChildren} school={school?.name ?? ""} />
        </Suspense>
      ) : null}

      {/* In the manual's order — report, what was reported, ask for leave,
          what was asked — so a phone reads each form with its own list
          under it, and a wide screen sets each list beside its form.
          items-start: a short list keeps its own height instead of
          stretching to the form's beside it. */}
      <div className="grid items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <SectionCard id="absence-report" title={t("reportTitle")} description={t("reportBody")}>
          <div className="space-y-4">
            <FormField id="absence-child" label={t("child")}>
              <NativeSelect value={selectedChildId} onChange={(e) => setChildId(e.target.value)}>
                {childOptions}
              </NativeSelect>
            </FormField>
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
            {/* The limit, and where a longer planned absence goes: the leave form below, where this child applies here. */}
            <p className="break-words text-sm text-muted-foreground">
              {t("spanHint")}{" "}
              {leaveChildren.some((child) => child.id === selectedChildId) ? (
                <a href="#leave-request" className="font-medium text-foreground underline underline-offset-4">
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
              disabled={absenceActions.report.isPending || !selectedChildId || !reportDate}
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
                const name = childName(report.studentId);
                const day = dayText(report.date);
                return (
                  <li
                    key={report.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                  >
                    <div className="min-w-0 space-y-1">
                      <p className="font-medium">{name}</p>
                      <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                        <span className="tabular-nums">
                          {day}
                          {report.startTime
                            ? ` · ${report.startTime.slice(0, 5)}–${report.endTime?.slice(0, 5) ?? ""}`
                            : ` · ${t("fullDay")}`}
                        </span>
                        <Badge variant="secondary">{t(`type${report.type}`)}</Badge>
                      </div>
                    </div>
                    {/* The gateway says (removable): its reporter, from the
                        school's today on, wherever the browser is. */}
                    {(report.removable ?? report.date.slice(0, 10) >= todayFor(childById.get(report.studentId))) ? (
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => askDelete(report)}
                        disabled={absenceActions.remove.isPending}
                        aria-label={t("deleteReportNamed", { name, date: day })}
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

        {/*
          Below the absence report and what was reported, which are what a morning is about, and across both columns on a wide screen.
          A boundary of its own. A child of age is named and not offered.
        */}
        {profile.role === "GUARDIAN" && activeChildren.length > 0 ? (
          <div className="empty:hidden lg:col-span-2">
            <Suspense fallback={null}>
              <FamilyComing
                childList={activeChildren.filter((child) => !child.ofAge).map((child) => ({ id: child.id, name: nameAmong(child, activeChildren) }))}
                ofAgeNames={activeChildren.filter((child) => child.ofAge).map((child) => nameAmong(child, activeChildren))}
              />
            </Suspense>
          </div>
        ) : null}

        {/* The report form's link lands here: clear of the sticky header. */}
        <SectionCard id="leave-request" className="scroll-mt-20" title={t("leaveTitle")} description={t("leaveBody")}>
          {ofAgeNames.length > 0 ? (
            <p className="mb-4 text-sm text-muted-foreground">{t("leaveChildrenOfAge", { count: ofAgeNames.length, names: ofAgeNames.join(", ") })}</p>
          ) : null}
          <div className="space-y-4" hidden={leaveChildren.length === 0}>
            <FormField id="leave-child" label={t("child")}>
              <NativeSelect
                value={selectedLeaveChildId}
                onChange={(e) => setLeaveChildId(e.target.value)}
              >
                {leaveChildren.map((child) => (
                  <option key={child.id} value={child.id}>
                    {nameAmong(child, children ?? [])}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
              <FormField id="leave-start" label={t("from")}>
                <DateField
                  label={t("from")}
                  id="leave-start"
                  min={leaveToday}
                  value={leaveFrom}
                  onChange={(value) => setLeaveStart(value)}
                />
              </FormField>
              <FormField id="leave-end" label={t("to")}>
                <DateField
                  label={t("to")}
                  id="leave-end"
                  min={leaveFrom}
                  max={lastLeaveDay(leaveFrom)}
                  value={leaveTo}
                  onChange={(value) => setLeaveEnd(value)}
                />
              </FormField>
            </div>
            {policyAsks(policy) ? (
              <Suspense fallback={null}>
                <LeavePolicyFields policy={policy} contact={leaveContact} problem={contactIssue} onChange={setLeaveContact} />
              </Suspense>
            ) : null}
            <FormField id="leave-reason" label={t("reason")}>
              <Textarea rows={3} value={leaveReason} onChange={(e) => setLeaveReason(e.target.value)} />
            </FormField>
            <Button
              className="w-full"
              onClick={doRequestLeave}
              disabled={
                leaveActions.request.isPending ||
                !selectedLeaveChildId ||
                leaveReason.trim().length < 3 ||
                contactIssue !== null
              }
            >
              {leaveActions.request.isPending ? (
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

        <SectionCard id="leave-requests" title={t("leavesTitle")}>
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
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{childName(leave.studentId)}</span>
                    <Badge variant={LEAVE_STATUS_VARIANT[leave.status]}>
                      {t(`status${leave.status}`)}
                    </Badge>
                  </div>
                  <p className="tabular-nums text-muted-foreground">
                    {spanText(leave.startDate, leave.endDate)}
                  </p>
                  <p className="truncate text-muted-foreground">{leave.reason}</p>
                  {leave.status !== "PENDING" && leave.decidedAs ? (
                    <p className="text-xs text-muted-foreground">
                      {t(leave.decidedAs === "MENTOR" ? "decidedByMentor" : "decidedByRektor")}
                    </p>
                  ) : null}
                  {leave.decisionNote ? (
                    <p className="text-xs text-muted-foreground">
                      {t("decisionNote")}: {leave.decisionNote}
                    </p>
                  ) : null}
                  {hasLeaveExtras(leave, profile.id) ? (
                    <Suspense fallback={null}>
                      <LeaveRowExtras
                        leave={leave}
                        name={childName(leave.studentId)}
                        pupil={savedName(leave.studentId)}
                        span={spanText(leave.startDate, leave.endDate)}
                        mayWithdraw={leave.requestedById === profile.id}
                        school={school?.name ?? ""}
                      />
                    </Suspense>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <PurgedNotice kind="LEAVE_REQUESTS" />
        </SectionCard>
      </div>

      {/* One card per child, each read under the guardian's own RLS: the
          statement's rows exist for a guardian only for their own children,
          so a child of another family is not even asked for. */}
      {profile.role === "GUARDIAN" ? (
        <Suspense fallback={null}>
          {(children ?? []).map((child) => (
            <TeachingTimeCard key={child.id} studentId={child.id} childName={nameAmong(child, children ?? [])} />
          ))}
        </Suspense>
      ) : null}

      {confirmUsed ? (
        <DialogLoadBoundary
          key={confirmLoad}
          onError={() => {
            // A chunk that failed to load says so in the reader's language;
            // the error's own text is English and technical.
            toast.error(tCommon("confirmLoadFailed"));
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
                deleting
                  ? t("deleteReportTitle", { name: childName(deleting.studentId), date: dayText(deleting.date) })
                  : ""
              }
              description={t("deleteReportBody")}
              confirmLabel={tCommon("delete")}
              loading={absenceActions.remove.isPending}
              onConfirm={() => {
                if (deleting) void doDeleteReport(deleting.id);
              }}
            />
          </Suspense>
        </DialogLoadBoundary>
      ) : null}
    </Page>
  );
}
