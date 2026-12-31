"use client";

import { useTranslations } from "next-intl";
import { stopText } from "@/components/day-move/stop-text";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { DayMoveStop } from "@/lib/day-move";

/** Asked before a cancelled lesson is reinstated into something: the class and the guardians are told the moment it is. */
export function ReinstateDialog({ lesson, day, stops, loading, onConfirm, onClose }: { lesson: string; day: string; stops: DayMoveStop[]; loading: boolean; onConfirm: () => void; onClose: () => void }) {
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
          <p>{t("reinstate.body")}</p>
          <ul className="list-disc pl-4 text-left text-foreground">
            {stops.map((stop, index) => (
              <li key={index}>{stopText(t, stop)}</li>
            ))}
          </ul>
        </div>
      }
      confirmLabel={t("reinstate.confirm")}
      destructive={false}
      loading={loading}
      onConfirm={onConfirm}
    />
  );
}
