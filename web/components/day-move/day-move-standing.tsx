"use client";

import { useTranslations } from "next-intl";
import { TriangleAlert } from "lucide-react";
import { useDayMoveStanding } from "@/lib/day-move-queries";
import { stopText } from "./stop-text";

/**
 * On a moved lesson's row of Dagsplanering: what stands against the time it has now (a teacher or a room that is busy there, another lesson of the class), which a change
 * made against the grundschema's own times cannot see. The date's rows share one read.
 */
export function DayMoveStandingNote({ date, lessonId }: { date: string; lessonId: string }) {
  const t = useTranslations("dayMove");
  const standing = useDayMoveStanding(date);
  if (standing.isError) return <span className="block whitespace-normal text-xs text-muted-foreground">{t("standingFailed")}</span>;
  const stops = standing.data?.find((row) => row.lessonId === lessonId)?.stops ?? [];
  if (stops.length === 0) return null;
  return (
    <span className="mt-1 flex max-w-64 items-start gap-1 whitespace-normal text-xs text-destructive">
      <TriangleAlert aria-hidden className="mt-0.5 h-3 w-3 shrink-0" />
      <span>
        {stops.map((stop, index) => (
          <span key={index} className="block">
            {stopText(t, stop)}
          </span>
        ))}
      </span>
    </span>
  );
}
