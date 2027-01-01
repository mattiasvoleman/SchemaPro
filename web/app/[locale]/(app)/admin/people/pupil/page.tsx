"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { UserX } from "lucide-react";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { DetailsSection } from "@/components/onboarding/details-section";
import { GroupsSection } from "@/components/onboarding/groups-section";
import { GuardiansSection } from "@/components/onboarding/guardians-section";
import { InvitationsSection } from "@/components/onboarding/invitations-section";
import { REMAINING_ID, RemainingSection } from "@/components/onboarding/remaining-section";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/ui/load-error";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { usePupilOnboarding } from "@/lib/pupil-onboarding-queries";

/** The page's own address, kept to what it shows. */
function writeAddress(studentId: string, yearId: string | null) {
  const search = new URLSearchParams(yearId === null ? { id: studentId } : { id: studentId, lasar: yearId });
  window.history.replaceState(window.history.state, "", `${window.location.pathname}?${search.toString()}`);
}

/**
 * Ny elev, and what is left for one pupil: one page that saves each section as it is done. `?id=` names the pupil, so that
 * the page can be sent to whoever does the rest; without it the page starts a new one. `?lasar=` says which läsår's halves
 * and groups are shown, for a link from another year. Nothing else of the pupil is in the address.
 */
export default function PupilPage() {
  const t = useTranslations("pupilOnboarding");
  // undefined until the address is read: a server render has none, and the new pupil's form must not flash on a pupil's page.
  const [id, setId] = useState<string | null | undefined>(undefined);
  const [year, setYear] = useState<string | null>(null);
  useEffect(() => {
    const address = new URLSearchParams(window.location.search);
    setId(address.get("id"));
    setYear(address.get("lasar"));
  }, []);
  const onboarding = usePupilOnboarding(id ?? null, year);
  const data = onboarding.data;
  const created = useRef(false);

  // The pupil just made: the next thing to read is what is left.
  useEffect(() => {
    if (!created.current || !data) return;
    created.current = false;
    document.getElementById(REMAINING_ID)?.focus();
  }, [data]);

  const onCreated = (studentId: string) => {
    created.current = true;
    writeAddress(studentId, null);
    setId(studentId);
  };
  const showYear = (yearId: string) => {
    writeAddress(id!, yearId);
    setYear(yearId);
  };

  const noSuch = onboarding.error instanceof ApiError && (onboarding.error.status === 404 || onboarding.error.status === 400);
  // A year the page cannot show (an old link, a year that is over) is left out, and the pupil is shown as without it.
  const staleYear = noSuch && year !== null;
  useEffect(() => {
    if (!staleYear || !id) return;
    writeAddress(id, null);
    setYear(null);
  }, [staleYear, id]);
  const notFound = noSuch && year === null;
  const title = data ? `${data.pupil.firstName} ${data.pupil.lastName}` : id === null ? t("newTitle") : t("pageTitle");

  return (
    <Page width="narrow">
      <PageHeader title={title} subtitle={id === null ? t("newSubtitle") : t("subtitle")} back={{ href: "/admin/people", label: t("backToPeople") }} />
      {id === undefined ? (
        <Skeleton className="h-48 w-full" />
      ) : id === null ? (
        <DetailsSection data={null} onCreated={onCreated} />
      ) : notFound ? (
        <EmptyState icon={UserX} headingLevel={2} title={t("notFound")} description={t("notFoundHint")} />
      ) : staleYear ? (
        <Skeleton className="h-48 w-full" />
      ) : onboarding.isError ? (
        <LoadError title={t("loadFailed")} headingLevel={2} />
      ) : !data ? (
        <Skeleton className="h-48 w-full" />
      ) : !data.pupil.isActive ? (
        <Notice title={t("endedTitle")}>{t("endedBody")}</Notice>
      ) : (
        <>
          <RemainingSection data={data} />
          <DetailsSection key={`details-${data.pupil.id}`} data={data} onCreated={onCreated} />
          <GuardiansSection key={`guardians-${data.pupil.id}`} data={data} />
          <GroupsSection key={`groups-${data.pupil.id}-${data.year?.id ?? ""}`} data={data} onYear={showYear} />
          <InvitationsSection data={data} />
        </>
      )}
    </Page>
  );
}
