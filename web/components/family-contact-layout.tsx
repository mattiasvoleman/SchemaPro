"use client";

import { useProfile } from "@/components/profile-context";
import { SchoolContactLine } from "@/components/school-contact-line";

/** A page that is everybody's: a pupil and a guardian have the school's contact last on it, as on their own pages. */
export default function FamilyContactLayout({ children }: { children: React.ReactNode }) {
  const role = useProfile().profile?.role;
  return (
    <>
      {children}
      {role === "STUDENT" || role === "GUARDIAN" ? <SchoolContactLine /> : null}
    </>
  );
}
