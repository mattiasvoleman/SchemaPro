import type { TrayBrick } from "@/lib/board-tray";

/*
 * THE BRICKS MARKED IN ATT LÄGGA (E5b), for the toolbar's Lägg det som går to ask about. The tray says which they are and may ask for the dialog; the dialog stays in the
 * toolbar, because it outlives the tray: the Ångra of a Ta in asks its second question of a head that is still drawn when the tray has been closed.
 *
 * It lives in a module of its own (E20) because two more doors ask for the dialog: the toast of a Gör plats that laid a brick offers *Föreslå det som blev över* (`askLeftOver`),
 * and a module that only asks for it must not carry the toolbar's head with it into its chunk.
 */
let marked: { yearId: string; bricks: readonly TrayBrick[]; asked: number; leftOver: boolean; leftOverYear: string } = { yearId: "", bricks: [], asked: 0, leftOver: false, leftOverYear: "" };
const listeners = new Set<() => void>();
const publish = (next: typeof marked) => {
  marked = next;
  for (const listener of listeners) listener();
};
export const markedBricks = {
  set: (yearId: string, bricks: readonly TrayBrick[]) => publish({ yearId, bricks, asked: marked.asked, leftOver: marked.leftOver, leftOverYear: marked.leftOverYear }),
  /** The tray's own button: the dialog is asked for, anew when it is open already, on the bricks that are marked. */
  ask: () => publish({ ...marked, asked: marked.asked + 1, leftOver: false, leftOverYear: "" }),
  /**
   * After a Gör plats that laid a brick (E20): the dialog is asked for on the whole school, whatever is marked, so that what is left over is proposed again. `yearId` is the year the brick was
   * laid in: the toast stands for 15 seconds, and a page that has been switched to another year in that time is not asked about the other one.
   */
  askLeftOver: (yearId: string) => publish({ ...marked, asked: marked.asked + 1, leftOver: true, leftOverYear: yearId }),
  get: () => marked,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};
