"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Users } from "lucide-react";
import { ChildAttendance } from "@/components/guardian/child-attendance";
import { useProfile } from "@/components/profile-context";
import { useMyChildren } from "@/lib/guardian-queries";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * /guardian/attendance — a child's attendance for the läsår, when the school
 * shows it to guardians (20270424090000). One child at a time. Always in the
 * menu: the page itself says when there is nothing to show and why.
 */
export default function GuardianAttendancePage() {
  const t = useTranslations("childAttendance");
  const { profile } = useProfile();
  const { data: children, isLoading, isError, refetch } = useMyChildren(profile.role === "GUARDIAN" ? profile.id : null);
  const [childId, setChildId] = useState<string | null>(null);
  // A pupil who has left is still a link; the gateway answers nothing about them.
  const active = (children ?? []).filter((child) => child.isActive);
  const selected = active.find((child) => child.id === childId) ?? active[0] ?? null;

  return (
    <Page width="wide">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      {isLoading ? (
        <div aria-busy="true">
          <Skeleton className="h-48 w-full" />
        </div>
      ) : isError ? (
        <LoadError
          title={t("childrenFailed")}
          headingLevel={2}
          action={
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              {t("retry")}
            </Button>
          }
        />
      ) : !selected ? (
        <EmptyState icon={Users} headingLevel={2} title={t("noChildren.title")} description={t("noChildren.body")} />
      ) : (
        <>
          {active.length > 1 ? (
            <div className="flex flex-wrap gap-1" role="group" aria-label={t("childLabel")}>
              {active.map((child) => (
                <Button
                  key={child.id}
                  size="sm"
                  variant={child.id === selected.id ? "secondary" : "ghost"}
                  aria-pressed={child.id === selected.id}
                  onClick={() => setChildId(child.id)}
                >
                  {/* Two with one first name are told apart by the whole name. */}
                  {active.some((other) => other.id !== child.id && other.firstName === child.firstName)
                    ? `${child.firstName} ${child.lastName}`
                    : child.firstName}
                </Button>
              ))}
            </div>
          ) : null}
          {/* Keyed by the child, so nothing of one child's stands under another's name. */}
          <ChildAttendance key={selected.id} child={selected} />
        </>
      )}
    </Page>
  );
}
