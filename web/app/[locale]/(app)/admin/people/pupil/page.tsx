"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Plus, UserX } from "lucide-react";
import { LazyReportDesk } from "@/components/absence/lazy-report-desk";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { DaySection } from "@/components/onboarding/day-section";
import { DetailsSection } from "@/components/onboarding/details-section";
import { GroupsSection } from "@/components/onboarding/groups-section";
import { GuardiansSection } from "@/components/onboarding/guardians-section";
import { InvitationsSection } from "@/components/onboarding/invitations-section";
import { REMAINING_ID, RemainingSection } from "@/components/onboarding/remaining-section";
import { useProfile } from "@/components/profile-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/ui/load-error";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import type { DeskPupil } from "@/lib/absence-desk";
import { profileWrites } from "@/lib/admin-areas";
import { ApiError } from "@/lib/api";
import { usePupilOnboarding } from "@/lib/pupil-onboarding-queries";
import { schoolToday } from "@/lib/scope-assessment-form";

/** The page's own address, kept to what it shows. */
function writeAddress(studentId: string, yearId: string | null) {
  const search = new URLSearchParams(yearId === null ? { id: studentId } : { id: studentId, lasar: yearId });
  window.history.replaceState(window.history.state, "", `${window.location.pathname}?${search.toString()}`);
}

/**
 * Ny elev, and what is left for one pupil: one page that saves each section as it is done. `?id=` names the pupil, so that
 * the page can be sent to whoever does the rest; without it the page starts a new one. `?lasar=` says which läsår's halves
 * and groups are shown, for a link from another year. Nothing else of the pupil is in the address; `?anmal=1`, which a hit in
 * Sök leads with, opens the box for an absence report and is taken off at once.
 */
export default function PupilPage() {
  const t = useTranslations("pupilOnboarding");
  const tCommon = useTranslations("common");
  const { profile, school } = useProfile();
  const writesDrift = profileWrites(profile.adminProfile === undefined ? "FULL" : profile.adminProfile, "DRIFT");
  const [desk, setDesk] = useState<{ open: boolean; pupil: DeskPupil } | null>(null);
  const [asked, setAsked] = useState(false);
  const reportButton = useRef<HTMLButtonElement>(null);
  // undefined until the address is read: a server render has none, and the new pupil's form must not flash on a pupil's page.
  const [id, setId] = useState<string | null | undefined>(undefined);
  const [year, setYear] = useState<string | null>(null);
  useEffect(() => {
    const address = new URLSearchParams(window.location.search);
    setId(address.get("id"));
    setYear(address.get("lasar"));
    setAsked(address.get("anmal") === "1");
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
  const mayReport = writesDrift && data?.pupil.isActive === true;
  const report = () => {
    if (!data) return;
    setDesk({
      open: true,
      pupil: {
        id: data.pupil.id,
        name: title,
        className: data.placement?.className ?? null,
        protectedIdentity: data.pupil.protectedIdentity === true,
        ofAge: data.pupil.ofAge === true,
      },
    });
  };
  // Asked for in the address: once, when the pupil has been read.
  useEffect(() => {
    if (!asked || !data || !id) return;
    setAsked(false);
    writeAddress(id, year);
    if (mayReport) report();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- report reads data and title, which are the ones of this answer.
  }, [asked, data, id, year, mayReport]);

  return (
    <Page width="narrow">
      <PageHeader
        title={title}
        subtitle={id === null ? t("newSubtitle") : t("subtitle")}
        back={{ href: "/admin/people", label: t("backToPeople") }}
        meta={data?.pupil.protectedIdentity ? <Badge variant="warning">{t("protected")}</Badge> : undefined}
        actions={
          mayReport ? (
            <Button ref={reportButton} onClick={report}>
              <Plus aria-hidden="true" />
              {t("reportAbsence")}
            </Button>
          ) : undefined
        }
      />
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
          <DaySection
            key={`day-${data.pupil.id}`}
            studentId={data.pupil.id}
            today={schoolToday(school?.timezone ?? "Europe/Stockholm")}
            timezone={school?.timezone ?? "Europe/Stockholm"}
            writes={writesDrift}
          />
          <RemainingSection data={data} />
          <DetailsSection key={`details-${data.pupil.id}`} data={data} onCreated={onCreated} />
          <GuardiansSection key={`guardians-${data.pupil.id}`} data={data} />
          <GroupsSection key={`groups-${data.pupil.id}`} data={data} onYear={showYear} />
          <InvitationsSection data={data} />
        </>
      )}
      {desk ? (
        <LazyReportDesk
          open={desk.open}
          onOpenChange={(open) => setDesk((current) => current && { ...current, open })}
          today={schoolToday(school?.timezone ?? "Europe/Stockholm")}
          changing={null}
          preset={desk.pupil}
          // The box cannot hand the focus back itself: its search field takes it before the dialog has seen who had it.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            reportButton.current?.focus();
          }}
          onFailed={() => {
            setDesk(null);
            toast.error(tCommon("error"));
          }}
        />
      ) : null}
    </Page>
  );
}
