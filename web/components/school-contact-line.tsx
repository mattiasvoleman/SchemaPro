"use client";

import { useTranslations } from "next-intl";
import { dialled, type SchoolContact } from "@/lib/school-contact";
import { useSchoolContact } from "@/lib/school-contact-queries";

interface Way {
  label: "absence" | "office" | "phone" | "email";
  text: string;
  href: string;
}

const byPhone = (label: Way["label"], phone: string): Way => ({ label, text: phone, href: `tel:${dialled(phone)}` });

/** The ways the school has filled in, in the order a family asks for them; one number for both is said once. */
export function waysOf({ absencePhone, phone, email }: SchoolContact): Way[] {
  const same = absencePhone !== null && phone !== null && dialled(absencePhone) === dialled(phone);
  return [
    ...(same ? [byPhone("phone", phone)] : []),
    ...(!same && absencePhone !== null ? [byPhone("absence", absencePhone)] : []),
    ...(!same && phone !== null ? [byPhone("office", phone)] : []),
    ...(email !== null ? [{ label: "email" as const, text: email, href: `mailto:${encodeURIComponent(email).replace("%40", "@")}` }] : []),
  ];
}

/**
 * How the school is reached, last on every page of a pupil's and a guardian's (their layouts), in the same place on each: the
 * texts there say "Kontakta skolan". Nothing is drawn where the school has filled nothing in, while it is read, or when the read fails.
 */
export function SchoolContactLine() {
  const t = useTranslations("schoolContact.line");
  const { data } = useSchoolContact();
  const ways = data ? waysOf(data) : [];
  if (ways.length === 0) return null;
  return (
    <section aria-label={t("title")} className="mt-6 flex flex-wrap gap-x-6 gap-y-1 border-t pt-4 text-sm text-muted-foreground print:hidden">
      {ways.map((way) => (
        <span key={way.label} className="inline-flex min-h-6 flex-wrap items-center gap-x-1.5">
          {t(way.label)}
          <a href={way.href} className="break-all py-0.5 font-medium text-foreground underline underline-offset-4">
            {way.text}
          </a>
        </span>
      ))}
    </section>
  );
}
