"use client";

import { lazy, Suspense, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, Send, Users } from "lucide-react";
import { useProfile } from "@/components/profile-context";
import {
  useLeaveRequestActions,
  useLeaveRequests,
  useRereadLeaveRequests,
  useMyChildren,
  type GuardianChild,
} from "@/lib/guardian-queries";
import { lastLeaveDay, leaveRequestError, lostLeaveAnswer } from "@/lib/leave-errors";
import { EMPTY_CONTACT, contactFields, contactProblem, hasLeaveExtras, policyAsks } from "@/lib/leave-policy";
import { useLeavePolicy } from "@/lib/leave-policy-queries";
import { LEAVE_STATUS_VARIANT } from "@/lib/status-variants";
import type { LeaveContact, LeavePolicy, LeaveRequest, MySchool } from "@/lib/types";
import { toDateString } from "@/lib/utils";
import { nameAmong, wholeNameAmong } from "@/lib/child-name";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { AbsenceCards, useAbsenceForm } from "@/components/absence/absence-cards";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DateField } from "@/components/ui/date-field";
import { FormField } from "@/components/ui/form-field";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/ui/empty-state";
import { PurgedNotice } from "@/components/retention/purged-notice";
import { LoadError } from "@/components/ui/load-error";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { NativeSelect } from "@/components/ui/native-select";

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
  // Here and not in the cards: it outlives the skeleton and the load error below, and the reports are asked for at once.
  const absenceForm = useAbsenceForm();
  const leavesQuery = useLeaveRequests();
  const rereadLeaves = useRereadLeaveRequests();
  const policyQuery = useLeavePolicy();
  const leaveActions = useLeaveRequestActions();
  const leaves = leavesQuery.data ?? [];

  const [leaveChildId, setLeaveChildId] = useState<string>("");
  const [leaveStart, setLeaveStart] = useState<string | null>(null);
  const [leaveEnd, setLeaveEnd] = useState<string | null>(null);
  const [leaveReason, setLeaveReason] = useState("");
  const [leaveContact, setLeaveContact] = useState<LeaveContact>(EMPTY_CONTACT);
  // The list is being read to say what became of a request that got no answer: the button stays busy until it has.
  const [leaveChecking, setLeaveChecking] = useState(false);

  const childById = useMemo(
    () => new Map((children ?? []).map((child) => [child.id, child])),
    [children],
  );
  // The schedule's children: a pupil who has left is still a link, but the
  // gateway answers their week with 404, so the card would offer a child
  // (even by default) whose week can never load.
  const activeChildren = (children ?? []).filter((child) => child.isActive);
  // A child of age reports their own absence and applies for their own leave: left out of both forms, with a line in each. A child who
  // has left is offered in neither form; what was reported and applied for stays listed.
  const leaveChildren = activeChildren.filter((child) => !child.ofAge);
  // Whom the report card knows: one who has left is among them, so that what was reported about them keeps its name.
  const minors = (children ?? []).filter((child) => !child.ofAge);
  const allLeft = (children?.length ?? 0) > 0 && activeChildren.length === 0;
  const ofAgeNames = activeChildren.filter((child) => child.ofAge).map((child) => nameAmong(child, children ?? []));
  const selectedLeaveChildId = leaveChildren.some((child) => child.id === leaveChildId) ? leaveChildId : (leaveChildren[0]?.id ?? "");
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

  // A leave's span is dates, not instants: written in the reader's language, read on the UTC noon of the day so no
  // timezone moves them.
  const span = useMemo(
    () => new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
    [locale],
  );
  const noon = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00Z`);
  const spanText = (from: string, to: string) =>
    from.slice(0, 10) === to.slice(0, 10) ? span.format(noon(from)) : span.formatRange(noon(from), noon(to));

  // Ledighetspolicy: the contact the school asks for, and what keeps it from being sent. Off as delivered.
  const policy = policyQuery.data;
  const contactAsk = policy?.contact ?? "OFF";
  const contactIssue = contactProblem(contactAsk, leaveContact);

  const doRequestLeave = async () => {
    if (!selectedLeaveChildId || leaveReason.trim().length < 3 || contactIssue !== null) return;
    const body = {
      studentId: selectedLeaveChildId,
      startDate: leaveFrom,
      endDate: leaveTo,
      reason: leaveReason.trim(),
      ...contactFields(contactAsk, leaveContact),
    };
    const empty = () => {
      setLeaveReason("");
      setLeaveContact(EMPTY_CONTACT);
    };
    try {
      const sent = await leaveActions.request.mutateAsync(body);
      toast.success(t(sent?.consentRequired ? "leaveSubmittedConsent" : "leaveSubmitted"));
      empty();
    } catch (error) {
      setLeaveChecking(true);
      const lost = await lostLeaveAnswer(error, body, profile.id, () => rereadLeaves(() => leavesQuery.refetch()));
      setLeaveChecking(false);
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
          ofAge: t("leaveChildCameOfAge"),
        }),
      );
    }
  };

  const header = (
    <>
      <PageHeader title={t("title")} subtitle={t(allLeft ? "subtitleAllLeft" : "subtitle")} />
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
        {allLeft ? <p className="text-sm text-muted-foreground lg:col-span-2">{t("allLeft", { count: children?.length ?? 0 })}</p> : null}
        <AbsenceCards
          form={absenceForm}
          students={minors.map((child) => ({
            id: child.id,
            today: todayFor(child),
            leaveHref: "#leave-request",
            named: { choice: nameAmong(child, children ?? []), row: childName(child.id) },
            left: !child.isActive,
          }))}
          note={ofAgeNames.length > 0 ? t("reportChildrenOfAge", { count: ofAgeNames.length, names: ofAgeNames.join(", ") }) : null}
          // The school's today is the children's: read again before the form goes there.
          onPastDay={async () => (await refetchChildren()).isSuccess}
          onCameOfAge={refetchChildren}
        />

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
        {activeChildren.length === 0 ? null : (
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
                  leaveChecking ||
                  !selectedLeaveChildId ||
                  leaveReason.trim().length < 3 ||
                  contactIssue !== null
                }
              >
                {leaveActions.request.isPending || leaveChecking ? (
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
        )}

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
    </Page>
  );
}
