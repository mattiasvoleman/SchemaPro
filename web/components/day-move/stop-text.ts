import type { useTranslations } from "next-intl";
import type { DayMoveStop } from "@/lib/day-move";

/** One stop of a move's judge, as the dialog and the row of a moved lesson say it. */
export function stopText(t: ReturnType<typeof useTranslations<"dayMove">>, stop: DayMoveStop): string {
  if (stop.kind === "OTHER_SCHOOL") {
    const schools = (stop.schools ?? []).join(", ");
    if (stop.resource === "TEACHER") return t("stop.OTHER_SCHOOL_TEACHER", { schools });
    return schools ? t("stop.OTHER_SCHOOL_LENT", { schools }) : t("stop.OTHER_SCHOOL_BORROWED");
  }
  const reason = t(`stop.${stop.kind}`);
  const other = stop.other;
  return other ? t("stop.with", { reason, subject: other.subjectName, className: other.className, start: other.start, end: other.end }) : reason;
}
