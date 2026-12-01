"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { useClassTeacherText } from "./use-class-teacher-text";
import { leftOf, type PublishRun } from "./use-publish-run";

/**
 * How a publication goes and went: "12 av 62 publicerade" while it runs in rounds (with a button to stop after the round that is out), what is left and why when it
 * stopped, and each draft once with what became of it. The caller says how an outcome is told (it knows its rooms), the words are the page's own.
 */
export function PublishRunNotice({
  run,
  onStop,
  onDismiss,
  renderOutcome,
}: {
  run: PublishRun;
  onStop: () => void;
  onDismiss: () => void;
  renderOutcome: (item: PublishRun["items"][number]) => ReactNode;
}) {
  const { t } = useClassTeacherText();
  const left = leftOf(run.items);
  const published = run.items.filter((item) => item.outcome.outcome === "PUBLISHED").length;
  return (
    <Notice tone="neutral" title={t("outcome.title")} onDismiss={run.running ? undefined : onDismiss}>
      {run.items.length > 0 ? <p className="mt-1 text-sm">{t("outcome.progress", { done: published, total: run.items.length })}</p> : null}
      {run.running && left ? (
        <div className="mt-2">
          <Button type="button" variant="outline" size="sm" onClick={onStop} disabled={run.stopping}>
            {run.stopping ? t("outcome.stopping") : t("outcome.stop")}
          </Button>
        </div>
      ) : null}
      {!run.running && left ? <p className="mt-1 text-sm">{t(`outcome.left.${left.reason}`, { count: left.count })}</p> : null}
      <ul className="mt-1 space-y-2">
        {run.items.map((item) => (
          <li key={item.id} className="space-y-1">
            <p className="text-sm">{item.label}</p>
            {renderOutcome(item)}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
