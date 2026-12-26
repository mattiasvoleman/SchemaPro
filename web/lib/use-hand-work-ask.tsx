"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { HandWork } from "@/lib/board-fill";
import { handWorkWords, undoTrayWords } from "@/lib/hand-work-words";

/*
 * THE SECOND QUESTION OF A RESTORE IN DIREKT, as a page uses it (E9; the first is the school's, lib/use-direct-reach-ask.tsx): a restore that would take published
 * lessons somebody has worked on is refused by the gateway (409 RESTORE_LOSES_HAND_WORK) until the reader has seen the numbers and sent the count back. Versioner
 * asks it in its own dialog; the Ångra on the toast of a Ta in (components/schedule/fill-dialog.tsx) runs after its dialog is gone, so the question is asked by whoever
 * outlives it (components/schedule/fill-head.tsx), and the toast's restore waits for the answer:
 *
 *   const handWork = useHandWorkAsk();
 *   const yes = await handWork.ask({ removed, moved, handChanged });   // true when the reader accepts the numbers
 *   …
 *   return <>{handWork.question}…</>;
 *
 * Asked every time, not once as the school's question is: what is on the days is not in the safety version the restore saves first. The words are Versioner's. The board's
 * Ångra of a lift from the tray asks the same way (app/[locale]/(app)/admin/timetable/use-undoable-edits.ts) with its own sentence (`from: "undo"`).
 *
 * A host that is gone (the reader left the page while the toast of a Ta in was up) cannot show the question, and a question that is never shown is never answered: it
 * is answered no, which the restore words ("Inget återställdes"), and not left pending for good with the toast gone and nothing said (g530).
 */
export function useHandWorkAsk(): { ask: (work: HandWork, from?: "undo") => Promise<boolean>; question: ReactNode } {
  const t = useTranslations("timetable");
  const [work, setWork] = useState<(HandWork & { from?: "undo" }) | null>(null);
  const settle = useRef<((accepted: boolean) => void) | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const resolve = settle.current;
      settle.current = null;
      resolve?.(false);
    };
  }, []);

  const ask = useCallback(
    (next: HandWork, from?: "undo") =>
      new Promise<boolean>((resolve) => {
        if (!mounted.current) {
          resolve(false);
          return;
        }
        // A question still open is let go with a no: a second restore asks its own.
        settle.current?.(false);
        settle.current = resolve;
        setWork(from ? { ...next, from } : next);
      }),
    [],
  );
  const answer = (accepted: boolean) => {
    const resolve = settle.current;
    settle.current = null;
    setWork(null);
    resolve?.(accepted);
  };

  const words = work ? (work.from === "undo" ? undoTrayWords(work) : handWorkWords(work)) : null;
  const question = (
    <ConfirmDialog
      open={work !== null}
      onOpenChange={(next) => {
        if (!next) answer(false);
      }}
      // The hand work is of two kinds, rows that go and rows that stay and lose a pupil's move for the day, and each is said as what it is, with its own number
      // (lib/hand-work-words.ts, g531 L-5): Versioner says it so, and so does the Ångra of a Ta in, which asks the same question.
      title={words ? t(words.title) : ""}
      description={words ? t(words.body, words.values) : ""}
      confirmLabel={t(work?.from === "undo" ? "undoTrayHandWorkConfirm" : "versionRestoreHandWorkConfirm")}
      destructive
      onConfirm={() => answer(true)}
    />
  );
  return { ask, question };
}
