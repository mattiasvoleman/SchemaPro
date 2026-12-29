import type { ReactNode } from "react";
import { Link } from "@/i18n/navigation";
import { placementLinkOfRefusal } from "@/lib/placement-link";
import type { StaffingWarning } from "@/lib/types";

/**
 * Länken till förläggningen som ett svar säger att en lektion lades på (LESSON_ON_PLACEMENT, den första), för brädets lata delar. Sidan själv hämtar adresshjälpen först när ett svar bär varningen
 * (timetable/page.tsx withPlacementLink).
 */
export function placementWarningLink(warnings: StaffingWarning[] | undefined, label: string): ReactNode {
  const found = warnings?.find((warning) => warning.code === "LESSON_ON_PLACEMENT");
  const href = found ? placementLinkOfRefusal(found.params, String(found.params.academicYearId)) : null;
  return href ? (
    <Link href={href} className="ml-auto shrink-0 text-sm font-medium underline underline-offset-4">
      {label}
    </Link>
  ) : undefined;
}
