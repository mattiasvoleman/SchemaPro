"use client";

import { lazy, Suspense, useState, type ComponentProps } from "react";
import { DialogLoadBoundary } from "@/components/schedule/dialog-load-boundary";
import type { ReportDeskDialog } from "./report-desk-dialog";

// The box and its search are fetched when it is first opened.
const load = () => lazy(() => import("./report-desk-dialog").then((module) => ({ default: module.ReportDeskDialog })));
let Desk = load();

/** The box for an absence report once it has been asked for. Where its code cannot be fetched the page is told, and the next press tries again. */
export function LazyReportDesk({ onFailed, ...props }: ComponentProps<typeof ReportDeskDialog> & { onFailed: () => void }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <DialogLoadBoundary
      key={attempt}
      onError={() => {
        Desk = load();
        setAttempt((current) => current + 1);
        onFailed();
      }}
    >
      <Suspense fallback={null}>
        <Desk {...props} />
      </Suspense>
    </DialogLoadBoundary>
  );
}
