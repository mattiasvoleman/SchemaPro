"use client";

import { useTranslations } from "next-intl";
import { stopText } from "@/components/day-move/stop-text";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { DayMoveStop } from "@/lib/day-move";

/** Asked before a cancelled lesson is reinstated into something: the class and the guardians are told the moment it is. */
export function ReinstateDialog({ lesson, stops, loading, onConfirm, onClose }: { lesson: string; stops: DayMoveStop[]; loading: boolean; onConfirm: () => void; onClose: () => void }) {
  const t = useTranslations("dayMove");
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("reinstate.title", { lesson })}
      description={t("reinstate.body")}
      confirmLabel={t("reinstate.confirm")}
      destructive={false}
      loading={loading}
      onConfirm={onConfirm}
    >
      <ul className="list-disc pl-4 text-sm">
        {stops.map((stop, index) => (
          <li key={index}>{stopText(t, stop)}</li>
        ))}
      </ul>
    </ConfirmDialog>
  );
}
