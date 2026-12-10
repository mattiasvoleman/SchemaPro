"use client";

import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { ListPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogLoadBoundary } from "@/components/schedule/dialog-load-boundary";
import { useHandWorkAsk } from "@/lib/use-hand-work-ask";
import type { FillDialogProps } from "@/components/schedule/fill-dialog";
import type { TrayBrick } from "@/lib/board-tray";

/*
 * LÄGG DET SOM GÅR, THE BUTTON IN THE BOARD'S TOOLBAR (E7a): small, drawn as the page mounts (it rides in the lesson dialogs' chunk beside the tray's own
 * head), and the dialog it opens is fetched the first time it is pressed, since a school asks for a fill a few times in a week. A dialog that does not
 * arrive is said in a toast, and the next press fetches it again; nothing of the dialog is in the route's first load.
 *
 * The head outlives the dialog, so it asks what the Ångra of a Ta in asks after the dialog has gone: the second question of a restore in Direkt (useHandWorkAsk).
 */
const lazyDialog = () => lazy(() => import("@/components/schedule/fill-dialog").then((module) => ({ default: module.FillDialog })));
let Dialog = lazyDialog();

/*
 * THE BRICKS MARKED IN ATT LÄGGA (E5b), for this button to ask about. The tray says which they are and may ask for the dialog; the dialog stays here, in the
 * toolbar, because it outlives the tray: the Ångra of a Ta in asks its second question of a head that is still drawn when the tray has been closed.
 */
let marked: { yearId: string; bricks: readonly TrayBrick[]; asked: number } = { yearId: "", bricks: [], asked: 0 };
const listeners = new Set<() => void>();
const publish = (next: typeof marked) => {
  marked = next;
  for (const listener of listeners) listener();
};
export const markedBricks = {
  set: (yearId: string, bricks: readonly TrayBrick[]) => publish({ yearId, bricks, asked: marked.asked }),
  /** The tray's own button: the dialog is asked for, anew when it is open already. */
  ask: () => publish({ ...marked, asked: marked.asked + 1 }),
  get: () => marked,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

export function FillHead(props: Omit<FillDialogProps, "open" | "onClose" | "askHandWork" | "bricks" | "onTaking"> & { writable: boolean }) {
  const t = useTranslations("fillDialog");
  const [open, setOpen] = useState(false);
  const mark = useSyncExternalStore(markedBricks.subscribe, markedBricks.get, markedBricks.get);
  // The tray's button asks for the dialog: opened (anew, when it is open) as the marked bricks' question. Asked before this head was drawn is not asked of it,
  // and asked while Ta in is writing is let go: a new dialog then would be shut by the old one's answer (g683 F12).
  const [seen, setSeen] = useState(mark.asked);
  const [drawn, setDrawn] = useState(mark.asked);
  const [taking, setTaking] = useState(false);
  if (mark.asked !== seen) {
    setSeen(mark.asked);
    if (!taking) {
      setDrawn(mark.asked);
      setOpen(true);
    }
  }
  /** The second question of the Ångra on the toast of a Ta in. It is asked here, since the dialog is gone by the time the toast is pressed (lib/use-hand-work-ask.tsx). */
  const handWork = useHandWorkAsk();
  const { writable, ...dialog } = props;
  if (!writable) return null;
  return (
    <>
      <Button size="sm" variant={open ? "default" : "outline"} aria-haspopup="dialog" onClick={() => setOpen(true)} data-writes="SCHEMALAGGNING DRIFT">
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
            <Dialog key={`${dialog.yearId}:${drawn}`} {...dialog} onTaking={setTaking} bricks={mark.yearId === dialog.yearId ? mark.bricks : []} askHandWork={handWork.ask} open onClose={() => setOpen(false)} />
          </Suspense>
        </DialogLoadBoundary>
      ) : null}
      {handWork.question}
    </>
  );
}
