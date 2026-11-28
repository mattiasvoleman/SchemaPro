/*
 * THE NAMES OF THE ROOMS A PROPOSAL IS DRAWN WITH (E5a, Annan ledig sal): a proposal names rooms by id, and the names are the page's own list.
 * The list of proposals (components/schedule/swap-dialog.tsx) has them and sets them here while it shows a proposal; the board's layer
 * (components/schedule/swap-layer.tsx), which is a different part of the tree and draws what swap-store.ts holds, reads them. Kept apart from
 * swap-store.ts because that is in the timetable's first load and this is read only by what is fetched when a proposal is first looked at.
 */
let name: ((id: string) => string | null) | null = null;

export const swapRoomNames = {
  /** The name of a room, or null when the page cannot say. */
  of: (id: string): string | null => name?.(id) ?? null,
  set(next: ((id: string) => string | null) | null): void {
    name = next;
  },
};
