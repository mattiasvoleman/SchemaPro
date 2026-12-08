import { useSyncExternalStore } from "react";
import { fillPreview } from "@/lib/fill-store";
import { swapPreview } from "@/lib/swap-store";

/*
 * WHETHER A PROPOSAL IS IN VIEW (E8): one of Byt plats, Gör plats or Lägg det som går has answered and is waiting to be taken in or thrown away. Each is a store of its own (swap-store.ts,
 * fill-store.ts), read by the layer the board draws it with (components/schedule/swap-behind.tsx, fill-behind.tsx) and by no other view of the week: the overview has no such layer, so
 * the page shows the board while a proposal is in view (page.tsx, `shownView`).
 */
const subscribe = (notify: () => void): (() => void) => {
  const stops = [swapPreview.subscribe(notify), fillPreview.subscribe(notify)];
  return () => {
    for (const stop of stops) stop();
  };
};
const shown = (): boolean => swapPreview.get() !== null || fillPreview.get() !== null;

export const useProposalShown = (): boolean => useSyncExternalStore(subscribe, shown, () => false);
