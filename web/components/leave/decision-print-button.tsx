"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LeaveDecisionDocument } from "./decision-document";

type Sheet = typeof import("./decision-sheet");
type Print = typeof import("./decision-print");

/**
 * "Spara beslutet" (K6b): the sheet and the print are fetched at the click, so a list of requests downloads nothing for
 * them. `markedCheck` is the pupil the school's own reader asks the marks about (a protected pupil's decision is not
 * printed by the school); a family passes none. The class on <html> lasts until the browser says the print is done
 * (afterprint), or else until the reader's next click or key, since not every browser says it.
 */
export function DecisionPrintButton({
  decision,
  named,
  markedCheck,
}: {
  decision: LeaveDecisionDocument;
  /** The button's name for a screen reader: whose decision and which days. */
  named: string;
  markedCheck?: string;
}) {
  const t = useTranslations("leaveDecision");
  const [loaded, setLoaded] = useState<{ sheet: Sheet; print: Print } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const mounted = useRef(true);
  const done = useRef<() => void>(() => undefined);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      done.current();
    };
  }, []);

  const print = loaded?.print;
  const ready = useCallback(() => {
    if (!print) return;
    const root = document.documentElement;
    const finish = () => {
      root.classList.remove("printing-sheet");
      window.removeEventListener("afterprint", finish);
      window.removeEventListener("pointerdown", finish);
      window.removeEventListener("keydown", finish);
      if (mounted.current) setLoaded(null);
    };
    done.current = finish;
    root.classList.add("printing-sheet");
    window.addEventListener("afterprint", finish);
    print.printDecisionSheet();
    // The dialog has closed when the reader can click or type on the page again.
    window.addEventListener("pointerdown", finish);
    window.addEventListener("keydown", finish);
  }, [print]);

  const start = async () => {
    if (preparing || loaded) return;
    setPreparing(true);
    try {
      const [sheet, printer] = await Promise.all([import("./decision-sheet"), import("./decision-print")]);
      if (markedCheck && (await printer.pupilIsMarked(markedCheck))) {
        toast.error(t("protected"));
        return;
      }
      if (mounted.current) setLoaded({ sheet, print: printer });
    } catch {
      toast.error(t("failed"));
    } finally {
      if (mounted.current) setPreparing(false);
    }
  };

  return (
    <>
      <Button size="sm" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal py-1" aria-label={named} disabled={preparing} onClick={() => void start()}>
        <Printer aria-hidden="true" />
        {t("save")}
      </Button>
      {loaded ? <loaded.sheet.DecisionSheet decision={decision} onReady={ready} /> : null}
    </>
  );
}
