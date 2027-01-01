"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useProfile } from "@/components/profile-context";
import { WRITER_ORDER, profileDecides, profileWrites, type AdminArea, type AdminProfile } from "@/lib/admin-areas";

/** What the signed-in administrator writes, and who writes what they do not (Ny elev shows it instead of a button). */
export function useAccess() {
  const me = useProfile().profile;
  const profile: AdminProfile | null = me?.adminProfile === undefined ? "FULL" : me.adminProfile;
  const locale = useLocale();
  const tAreas = useTranslations("adminAreas");
  const writes = useCallback((area: AdminArea) => profileWrites(profile, area), [profile]);
  const writersOf = useCallback(
    (area: AdminArea) =>
      new Intl.ListFormat(locale, { type: "disjunction" }).format(
        WRITER_ORDER.filter((writer) => profileWrites(writer, area)).map((writer) => tAreas(`doer.${writer}`)),
      ),
    [locale, tAreas],
  );
  return { writes, writersOf, decides: profileDecides(profile) };
}

/** After a save: a button that went away, or was disabled while it saved, took the focus with it; the section takes it back. */
export function keepFocus(sectionId: string) {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) document.getElementById(sectionId)?.focus();
  });
}
