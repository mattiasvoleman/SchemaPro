"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { keepFocus, useAccess } from "@/components/onboarding/access";
import { useProfile } from "@/components/profile-context";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/section-card";
import { apiErrorText } from "@/lib/api-error-text";
import { formatStamp } from "@/lib/employment-history-view";
import { useSaved } from "@/lib/pupil-onboarding-queries";
import { SECTIONS, type PupilOnboarding } from "@/lib/pupil-onboarding";
import { useInvitations } from "@/lib/queries";

/**
 * Inbjudan, last and only on a press: the pupil and the guardians, each with whether they have been invited, and what is in
 * the way for one who cannot be.
 */
export function InvitationsSection({ data }: { data: PupilOnboarding }) {
  const t = useTranslations("pupilOnboarding");
  const tPeople = useTranslations("people");
  const tCommon = useTranslations("common");
  const { writes, writersOf } = useAccess();
  const timezone = useProfile().school?.timezone ?? "Europe/Stockholm";
  const invitations = useInvitations();
  const saved = useSaved();
  const [busy, setBusy] = useState(false);

  const people = [
    { id: data.pupil.id, firstName: data.pupil.firstName, lastName: data.pupil.lastName, email: data.pupil.email, invitedAt: data.pupil.invitedAt, isPupil: true },
    ...data.guardians
      .filter((guardian) => guardian.isActive)
      .map((guardian) => ({
        id: guardian.guardianId,
        firstName: guardian.firstName,
        lastName: guardian.lastName,
        email: guardian.email,
        invitedAt: guardian.invitedAt,
        isPupil: false,
      })),
  ];

  const invite = async (person: (typeof people)[number]) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await invitations.inviteOne.mutateAsync(person.id);
      toast.success(
        result.emailSent
          ? tPeople("invitationSent", { name: person.firstName })
          : result.loginMoved
            ? tPeople("invitationLoginMoved", { name: person.firstName })
            : result.sharedLogin
              ? tPeople("invitationSharedLogin", { name: person.firstName })
              : tPeople("invitationAlreadyRegistered", { name: person.firstName }),
      );
      await saved();
      keepFocus(SECTIONS.invitations);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SectionCard id={SECTIONS.invitations} tabIndex={-1} className="scroll-mt-20" title={t("invitationsTitle")} description={t("invitationsHelp")}>
      {data.placement?.starts ? <p className="text-sm">{t("notStarted", { year: data.placement.academicYearName })}</p> : null}
      <ul className="divide-y text-sm">
        {people.map((person) => {
          const name = `${person.firstName} ${person.lastName}`;
          return (
            <li key={person.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {name}
                <span className="block text-muted-foreground">
                  {person.isPupil ? t("thePupil") : t("aGuardian")}
                  {" · "}
                  {person.invitedAt ? t("invitedOn", { when: formatStamp(person.invitedAt, timezone) }) : person.email ? t("notInvited") : t("cannotInvite")}
                </span>
              </span>
              {writes("PERSONAL") && person.email ? (
                <Button
                  variant="outline"
                  size="sm"
                  aria-disabled={busy || undefined}
                  aria-label={person.invitedAt ? tPeople("resendInvitationTo", { name }) : tPeople("sendInvitationTo", { name })}
                  onClick={() => void invite(person)}
                >
                  {person.invitedAt ? tPeople("resendInvitation") : tPeople("sendInvitation")}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {writes("PERSONAL") ? null : <p className="text-sm text-muted-foreground">{t("invitedBy", { writers: writersOf("PERSONAL") })}</p>}
    </SectionCard>
  );
}
