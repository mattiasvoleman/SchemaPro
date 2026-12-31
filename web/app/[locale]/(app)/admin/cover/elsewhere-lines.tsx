"use client";

import { useTranslations } from "next-intl";
import { Info } from "lucide-react";
import type { AlsoElsewhere } from "@/lib/cover-types";

/**
 * A vikarie who is at another school of the huvudman then. In the ordinary text colour, not as a note: if they are there too, a class stands without a teacher. No warning colour and nothing to tick off, for an
 * administrator may well know it already.
 */
export function ElsewhereLines({ at, nameOf }: { at: AlsoElsewhere[] | undefined; nameOf: (userId: string) => string }) {
  const t = useTranslations("coverBoard");
  return (at ?? []).map((one) => (
    <span key={one.teacherId} className="flex max-w-72 items-start gap-1.5 whitespace-normal text-sm text-foreground">
      <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{t("elsewhere", { name: nameOf(one.teacherId), schools: one.schools })}</span>
    </span>
  ));
}
