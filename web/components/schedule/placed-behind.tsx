"use client";

import { useSyncExternalStore } from "react";
import type { GridLanes } from "@/lib/card-lanes";
import { placedCards } from "@/lib/placed-store";
import { useLazyModule } from "@/lib/use-lazy-module";

/*
 * The board's layer for the förläggningar no lesson stands for (L2e), as fill-behind.tsx is for a proposal: all that is in the route's first load is the store's value and a hook that fetches the
 * layer the first time there is a card to draw, so that a school without förläggningar fetches nothing. A chunk that does not arrive draws no card.
 */
function PlacedDay({ day, scale, lanes }: { day: number; scale: { startMinutes: number; pxPerMinute: number }; lanes?: GridLanes }) {
  const cards = useSyncExternalStore(placedCards.subscribe, placedCards.get, () => null);
  const layer = useLazyModule(() => import("./placed-layer"), () => {}, cards !== null);
  return cards && layer && lanes ? <layer.default day={day} scale={scale} cards={cards} lanes={lanes} /> : null;
}

/** `lanes`: where the grid laid this board's cards of the day; a card with none here is another board's. */
export const placedBehind = (day: number, scale: { startMinutes: number; pxPerMinute: number }, lanes?: GridLanes) => <PlacedDay day={day} scale={scale} lanes={lanes} />;
