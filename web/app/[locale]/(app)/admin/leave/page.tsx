"use client";

import { Suspense, lazy, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ClipboardCheck, Pencil } from "lucide-react";
import { leaveActionError } from "@/lib/leave-errors";
import { useLeaveDelegation, useLeaveInbox, useLeaveInboxActions } from "@/lib/leave-queries";
import { useLeavePolicy } from "@/lib/leave-policy-queries";
import { DecisionList, type Decision } from "@/components/admin/decision-list";
import { DelegationNotice } from "@/components/leave/delegation-notice";
import { LeavePolicyCard } from "@/components/leave/leave-policy-card";
import { useLeaveRows } from "@/components/leave/leave-rows";
import { isDecided } from "@/components/leave/decision-document";
import { SchoolDecisionButton } from "@/components/leave/school-decision-button";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { DialogLoadBoundary } from "@/components/schedule/dialog-load-boundary";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PurgedNotice } from "@/components/retention/purged-notice";
import { useProfile } from "@/components/profile-context";
import { profileDecides } from "@/lib/admin-areas";
import { FilterBar } from "@/components/ui/filter-bar";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiErrorText } from "@/lib/api-error-text";

const DelegationDialog = lazy(() =>
  import("@/components/leave/delegation-dialog").then((module) => ({ default: module.DelegationDialog })),
);

const FILTERS = ["PENDING", "APPROVED", "REJECTED", "GUARDIAN_DECLINED", "WITHDRAWN"] as const;
type Filter = (typeof FILTERS)[number];
const isFilter = (value: string | null): value is Filter => FILTERS.some((filter) => filter === value);

/**
 * The tab the address asks for, handed up whenever the address changes: the link of a notice leads here from the bell
 * with `?filter=GUARDIAN_DECLINED` (a guardian's no ended the request, and that is the tab it is under), also when the
 * administrator is on the page already, where nothing mounts again. A component of its own, because useSearchParams
 * needs a Suspense boundary of its own to prerender, and the page must not wait for it.
 */
function FilterOfAddress({ onFilter }: { onFilter: (filter: Filter) => void }) {
  const asked = useSearchParams().get("filter");
  useEffect(() => {
    if (isFilter(asked)) onFilter(asked);
  }, [asked, onFilter]);
  return null;
}

/**
 * Ledighetsansökningar: rektor's inbox, through the gateway
 * (GET /api/v1/leave-requests), with rektor's delegation above it.
 *
 * Pending requests come in two lists: the ones rektor decides (over the
 * delegation's limit, a pupil with no mentor on those dates, passed on by the
 * mentor, or every request when nothing is delegated) and the ones that wait
 * for the pupil's mentor. Rektor may decide those too; the first decision
 * wins. Every row says its skoldagar and the pupil's leave so far this läsår.
 *
 * Ledighetspolicy (K4): below the lists, the school's three choices for how it
 * receives a request (LeavePolicyCard). A request that waits for a guardian's
 * consent is listed but cannot be decided, and one a guardian's no ended has
 * a tab of its own, offered while the school asks for consent.
 */
export default function LeaveRequestsPage() {
  const t = useTranslations("adminLeave");
  const tGuardian = useTranslations("guardian");
  const tInbox = useTranslations("leaveInbox");
  const tCommon = useTranslations("common");
  const [filter, setFilter] = useState<Filter>("PENDING");
  // The tab of the ended requests is shown while the filter is on it, whatever the school asks for now. The address
  // follows the tab, so that the bell's link to a tab other than the one shown is a change of the address, and a
  // link to the one shown is no change to make.
  const choose = (value: Filter) => {
    setFilter(value);
    window.history.replaceState(null, "", value === "PENDING" ? window.location.pathname : `?filter=${value}`);
  };
  const inbox = useLeaveInbox(filter);
  const delegation = useLeaveDelegation();
  const policy = useLeavePolicy();
  const actions = useLeaveInboxActions();
  const [editOpen, setEditOpen] = useState(false);
  const [editUsed, setEditUsed] = useState(false);
  const [editLoad, setEditLoad] = useState(0);
  // Roller i skolan: delegating leave decisions to the mentors is rektor's
  // (or a full administrator's); anybody else reads the delegation.
  const { profile: me, school } = useProfile();
  const decides = profileDecides(me?.adminProfile === undefined ? "FULL" : me.adminProfile);

  const current = delegation.data?.current ?? null;
  const rowOf = useLeaveRows("admin", current, undefined, (request, period) =>
    isDecided(request.status) ? <SchoolDecisionButton key="decision" request={request} school={school?.name ?? ""} period={period} /> : null,
  );
  const requests = inbox.data ?? [];

  const decide = async (id: string, status: Decision, note: string | undefined) => {
    try {
      const result = await actions.decide.mutateAsync({ id, status, note });
      toast.success(status === "APPROVED" ? t("approved", { count: result.absenceDays }) : t("rejected"));
      // The row is gone from the waiting ones with its warning, so the answer says it: nobody was told.
      if (result.decisionNoticeReachesNobody) toast.warning(tInbox(result.decisionNoticePupilOfAge ? "nobodyToldPupil" : "nobodyTold"), { duration: 20_000 });
    } catch (error) {
      toast.error(
        leaveActionError(error, "admin", {
          alreadyDecided: tInbox("alreadyDecided"),
          fallback: tCommon,
          awaitingConsent: t("awaitingConsent"),
        }),
      );
    }
  };

  const save = async (body: { mentorMaxSchoolDays: number | null; reference?: string }) => {
    try {
      await actions.delegate.mutateAsync(body);
      toast.success(t("delegationSaved"));
      setEditOpen(false);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const list = (id: string, title: string, rows: typeof requests) => (
    <DecisionList
      id={id}
      title={title}
      requests={rows.map(rowOf)}
      labels={{ approve: t("approve"), reject: t("reject"), note: t("noteLabel") }}
      rejectCopy={(request) => {
        const leave = rows.find((candidate) => candidate.id === request.id);
        const body = leave?.decisionNoticeReachesNobody ? tInbox(leave.decisionNoticePupilOfAge ? "rejectBodyNobodyToldPupil" : "rejectBodyNobodyTold") : t("rejectBody");
        return { title: t("rejectTitle", { name: leave?.student.name ?? "—" }), body };
      }}
      deciding={actions.decide.isPending ? (actions.decide.variables?.id ?? null) : null}
      onDecide={decide}
      writes="DRIFT"
    />
  );

  const rektors = requests.filter((request) => request.decides !== "MENTOR");
  const mentors = requests.filter((request) => request.decides === "MENTOR");

  return (
    <Page>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      {delegation.isError ? (
        <LoadError variant="inline" title={t("delegationFailed")} hint={t("delegationFailedHint")} />
      ) : delegation.isLoading ? null : (
        <DelegationNotice
          delegation={current}
          action={
            decides ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditUsed(true);
                  setEditOpen(true);
                }}
                data-writes="DECIDES"
              >
                <Pencil aria-hidden="true" />
                {t("delegationEdit")}
              </Button>
            ) : undefined
          }
        />
      )}

      <FilterBar>
        <Suspense fallback={null}>
          <FilterOfAddress onFilter={setFilter} />
        </Suspense>
        {/* Five tabs are wider than a phone: the row scrolls (from its start, not its middle) instead of the page. */}
        <Tabs value={filter} onValueChange={(value) => choose(value as Filter)} className="min-w-0 max-w-full">
          <TabsList aria-label={t("filterLabel")} className="max-w-full justify-start overflow-x-auto">
            <TabsTrigger value="PENDING">{tGuardian("statusPENDING")}</TabsTrigger>
            <TabsTrigger value="APPROVED">{tGuardian("statusAPPROVED")}</TabsTrigger>
            <TabsTrigger value="REJECTED">{tGuardian("statusREJECTED")}</TabsTrigger>
            {policy.data?.requireAllGuardians || filter === "GUARDIAN_DECLINED" ? (
              <TabsTrigger value="GUARDIAN_DECLINED">{t("filterGUARDIAN_DECLINED")}</TabsTrigger>
            ) : null}
            <TabsTrigger value="WITHDRAWN">{t("filterWITHDRAWN")}</TabsTrigger>
          </TabsList>
        </Tabs>
      </FilterBar>

      {/* Decided requests end in the past, and gallring takes the old ones. */}
      {filter !== "PENDING" ? <PurgedNotice kind="LEAVE_REQUESTS" /> : null}

      {inbox.isLoading ? (
        <div aria-busy="true">
          <Skeleton className="h-64 w-full" />
        </div>
      ) : inbox.isError ? (
        <LoadError title={t("loadFailed")} hint={t("loadFailedHint")} headingLevel={2} />
      ) : requests.length === 0 ? (
        <EmptyState
          icon={ClipboardCheck}
          title={t("emptyTitle", { status: filter })}
          description={t("emptyHint")}
          headingLevel={2}
        />
      ) : filter === "PENDING" ? (
        <>
          {rektors.length > 0 ? list("leave-requests", t("listRektor"), rektors) : null}
          {mentors.length > 0 ? list("leave-requests-mentor", t("listMentor"), mentors) : null}
        </>
      ) : (
        list("leave-requests", t("listTitle", { status: filter }), requests)
      )}

      <LeavePolicyCard decides={decides} />

      {editUsed ? (
        <DialogLoadBoundary
          key={editLoad}
          onError={() => {
            toast.error(tCommon("confirmLoadFailed"));
            setEditOpen(false);
            setEditUsed(false);
            setEditLoad((attempt) => attempt + 1);
          }}
        >
          <Suspense fallback={null}>
            <DelegationDialog
              key={current?.decidedAt ?? "none"}
              open={editOpen}
              onOpenChange={setEditOpen}
              current={current}
              history={delegation.data?.history ?? []}
              pending={actions.delegate.isPending}
              onSave={save}
            />
          </Suspense>
        </DialogLoadBoundary>
      ) : null}
    </Page>
  );
}
