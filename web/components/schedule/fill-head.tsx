"use client";

import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { ListPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogLoadBoundary } from "@/components/schedule/dialog-load-boundary";
import { useHandWorkAsk } from "@/lib/use-hand-work-ask";
import type { FillDialogProps } from "@/components/schedule/fill-dialog";
import { markedBricks } from "@/lib/marked-bricks";

/*
 * LÄGG DET SOM GÅR, THE BUTTON IN THE BOARD'S TOOLBAR (E7a): small, drawn as the page mounts (it rides in the lesson dialogs' chunk beside the tray's own
 * head), and the dialog it opens is fetched the first time it is pressed, since a school asks for a fill a few times in a week. A dialog that does not
 * arrive is said in a toast, and the next press fetches it again; nothing of the dialog is in the route's first load.
 *
 * The head outlives the dialog, so it asks what the Ångra of a Ta in asks after the dialog has gone: the second question of a restore in Direkt (useHandWorkAsk).
 */
const lazyDialog = () => lazy(() => import("@/components/schedule/fill-dialog").then((module) => ({ default: module.FillDialog })));
let Dialog = lazyDialog();

// The bricks marked in Att lägga, and the asking for the dialog, are lib/marked-bricks.ts (E20); this file still names the store for the tray and the tests that have it from here.
export { markedBricks };

export function FillHead(props: Omit<FillDialogProps, "open" | "onClose" | "askHandWork" | "bricks" | "openOn" | "onTaking"> & { writable: boolean }) {
  const t = useTranslations("fillDialog");
  const [open, setOpen] = useState(false);
  const mark = useSyncExternalStore(markedBricks.subscribe, markedBricks.get, markedBricks.get);
  // The tray's button asks for the dialog: opened (anew, when it is open) as the marked bricks' question. Asked before this head was drawn is not asked of it,
  // and asked while Ta in is writing is let go: a new dialog then would be shut by the old one's answer (g683 F12).
  const [seen, setSeen] = useState(mark.asked);
  const [drawn, setDrawn] = useState(mark.asked);
  /** What the dialog that is drawn was asked for: the whole school's left over (the toast of a Gör plats, E20), and not the marked bricks. */
  const [leftOver, setLeftOver] = useState(false);
  const [taking, setTaking] = useState(false);
  if (mark.asked !== seen) {
    setSeen(mark.asked);
    // A question for the left over of another year than the page shows is let go (the toast of a Gör plats stands for 15 seconds, and the page may have been switched meanwhile).
    if (!taking && (!mark.leftOver || mark.leftOverYear === props.yearId)) {
      setDrawn(mark.asked);
      setLeftOver(mark.leftOver);
      setOpen(true);
    }
  }
  /** The second question of the Ångra on the toast of a Ta in. It is asked here, since the dialog is gone by the time the toast is pressed (lib/use-hand-work-ask.tsx). */
  const handWork = useHandWorkAsk();
  const { writable, ...dialog } = props;
  if (!writable) return null;
  return (
    <>
      <Button size="sm" variant={open ? "default" : "outline"} aria-haspopup="dialog" onClick={() => {
          // The toolbar's own button is not the toast's question (E20): a dialog it opens is on what is marked, also after the toast has asked for the whole school's left over.
          if (!open) setLeftOver(false);
          setOpen(true);
        }} data-writes="SCHEMALAGGNING DRIFT">
        <ListPlus />
        {t("button")}
      </Button>
      {open ? (
        <DialogLoadBoundary
          onError={() => {
            // A lazy() keeps a rejected fetch for good: a fresh wrapper is what makes the next press fetch again.
            Dialog = lazyDialog();
            setOpen(false);
            toast.error(t("loadFailed"));
          }}
        >
          <Suspense fallback={null}>
            {/* A proposal belongs to the year it was asked for: the dialog is not modal, so the page can be switched to another year while one stands. A new key
                is a new dialog (the old one's cleanup takes its proposal off the board) with nothing asked yet. */}
            <Dialog key={`${dialog.yearId}:${drawn}`} {...dialog} onTaking={setTaking} bricks={!leftOver && mark.yearId === dialog.yearId ? mark.bricks : []} openOn={leftOver ? "SCHOOL" : undefined} askHandWork={handWork.ask} open onClose={() => setOpen(false)} />
          </Suspense>
        </DialogLoadBoundary>
      ) : null}
      {handWork.question}
    </>
  );
}
