"use client";

import { useTranslations } from "next-intl";
import { stopText } from "@/components/day-move/stop-text";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { DayMoveStop } from "@/lib/day-move";

/** Asked before a cancelled lesson is reinstated into something, or with its teacher away: the class and the guardians are told the moment it is. */
export function ReinstateDialog({ lesson, day, stops, teacherAway, loading, onConfirm, onClose }: { lesson: string; day: string; stops: DayMoveStop[]; teacherAway: boolean; loading: boolean; onConfirm: () => void; onClose: () => void }) {
  const t = useTranslations("dayMove");
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("reinstate.title", { lesson, day })}
      // The list is part of the description, so that a screen reader hears what stands against the lesson and not only that something does.
      description={
        <div className="space-y-3">
          <p>{t(stops.length > 0 ? "reinstate.body" : "reinstate.bodyOpen")}</p>
          {stops.length > 0 ? (
            <ul className="list-disc pl-4 text-left text-foreground">
              {stops.map((stop, index) => (
                <li key={index}>{stopText(t, stop)}</li>
              ))}
            </ul>
          ) : null}
          {teacherAway ? <p className="text-foreground">{t("notice.BECOMES_OPEN")}</p> : null}
        </div>
      }
      confirmLabel={t("reinstate.confirm")}
      destructive={false}
      loading={loading}
      onConfirm={onConfirm}
    />
  );
}
