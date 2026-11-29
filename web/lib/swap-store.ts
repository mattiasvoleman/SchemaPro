import type { SwapProposal } from "@/lib/swaps";

/*
 * THE PROPOSAL THE BOARD SHOWS (E5a): the one the schemaläggare is looking at in the list of Gör plats or Byt plats, which the board draws as
 * outlines over the lessons it moves and the places they go to (components/schedule/swap-layer.tsx). Kept outside React because the list that
 * sets it and the board that draws it are in different parts of the tree, and kept as small as it is because the timetable's first load carries
 * it (components/schedule/swap-behind.tsx): everything that draws or asks is fetched when a proposal is first looked at.
 */
/**
 * The proposal and the names of the rooms it mentions, which are the page's own (a proposal names rooms by id): they travel WITH the proposal, so the layer
 * that draws it reads the names of the list that showed it, a list that goes takes its names with it, and a name that arrives late draws again
 * (E5a, g526 L-6, L-7). Types only: nothing here that the first load carries is bigger for it.
 */
export type PreviewedProposal = SwapProposal & { roomNames?: Readonly<Record<string, string>> };

let shown: PreviewedProposal | null = null;
/**
 * The board's layer did not arrive (a chunk that was not fetched): what the proposal is has not been drawn, and the list it came from says so (g548 L-2). It is about the
 * layer and not about a proposal, so a proposal that takes the place of another does not clear it (the layer is no nearer: nothing fetches it again while a proposal is in view);
 * a fetch that begins does (`beginDraw`: the board fetches the layer when a proposal is first in view after none was).
 */
let failed = false;
const listeners = new Set<() => void>();

const announce = (): void => {
  for (const listener of [...listeners]) listener();
};

export const swapPreview = {
  get: (): PreviewedProposal | null => shown,
  set(next: PreviewedProposal | null): void {
    shown = next;
    announce();
  },
  /** Whether the layer that draws the proposal failed to arrive. */
  drawFailed: (): boolean => failed,
  /** Told by the board when it starts fetching the layer: the last failure is of the last fetch. */
  beginDraw(): void {
    if (!failed) return;
    failed = false;
    announce();
  },
  /** Told by the board when the layer's chunk does not come. Every column of the week tells it, so it is said once. */
  failToDraw(): void {
    if (failed) return;
    failed = true;
    announce();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
