import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { addressSearch, readAddress, type AddressColour, type AddressPer, type AddressView } from "@/lib/timetable-address";

/** What the page holds of what it shows: the address (lib/timetable-address.ts) is this, and this is the address. */
export interface ShownState {
  /** What the reader chose; null while they have chosen none and the page's rule decides. */
  view: AddressView | null;
  per: AddressPer;
  groups: string[];
  teachers: string[];
  rooms: string[];
  beside: string | null;
  colour: AddressColour;
}

export interface ShownSetters {
  view: Dispatch<SetStateAction<AddressView | null>>;
  per: Dispatch<SetStateAction<AddressPer>>;
  groups: Dispatch<SetStateAction<string[]>>;
  teachers: Dispatch<SetStateAction<string[]>>;
  rooms: Dispatch<SetStateAction<string[]>>;
  beside: Dispatch<SetStateAction<string | null>>;
  colour: Dispatch<SetStateAction<AddressColour>>;
}

/** What the school has, once the page has read it (undefined until it has: nothing is judged unknown before the lists are in). */
export interface KnownIds {
  groups?: { has(id: string): boolean };
  teachers?: { has(id: string): boolean };
  rooms?: { has(id: string): boolean };
  lessons?: { has(id: string): boolean };
}

const keep = (ids: string[], known: { has(id: string): boolean } | undefined): string[] => {
  if (!known) return ids;
  const kept = ids.filter((id) => known.has(id));
  return kept.length === ids.length ? ids : kept;
};

/**
 * THE ADDRESS AND THE PAGE (E8 PR 3). What the page shows is read from the address once, after mount (as the planning year's ?year= is, from window.location in an effect; and the page's reads wait for
 * the year, which waits for the address, so nothing is drawn for a view the address then replaces), and written back as it changes: replaceState and not a new entry in the history, since a filter is
 * not a place to go back to, and not the router's own navigation, which would ask the server for the route again for what this page holds already. The write has no state of its own, so that Next's
 * wrapper of replaceState takes it in (it moves useSearchParams and asks for nothing, measured in g653c): see the write below.
 *
 * An id in the address that the school no longer has (a class that was removed, a lesson that was deleted, a link kept for months) is let go once the lists are in, and so goes out of the address too.
 *
 * A NAVIGATION TO THE PAGE'S OWN ROUTE is an address the page did not write (g653 F3): the menu's row for the page the reader is on is a soft navigation to the route with no parameters, which Next does
 * without drawing the page again, so the address is empty while the page still shows the overview and the colour that were chosen, and a copy of it opens the defaults. `follow` is what a component that is
 * told of a navigation (address-follows-navigation.tsx) calls: if the address is not the one the page wrote last, and does not say what the page shows, the page takes what it says: an empty address is
 * "start over", the page's own defaults (the view by the rule for the school, colour by subject, no filter).
 */
export function useTimetableAddress(shown: ShownState, set: ShownSetters, known: KnownIds): { follow: () => void } {
  const [read, setRead] = useState(false);
  // What the page shows and what it knows, as the latest render has it, for `follow`, which is called from an effect of another component.
  const latest = useRef({ shown, known });
  latest.current = { shown, known };
  // The search of the address as the page last left it (read or written): an address that is that is the page's own, whatever the state is by now (a write that is waiting for its effect).
  const left = useRef<string | null>(null);
  const take = (search: string) => {
    const address = readAddress(search);
    const { known: lists } = latest.current;
    set.view(address.view);
    set.per(address.per);
    set.groups(keep(address.groups, lists.groups));
    set.teachers(keep(address.teachers, lists.teachers));
    set.rooms(keep(address.rooms, lists.rooms));
    set.beside(address.beside && lists.lessons && !lists.lessons.has(address.beside) ? null : address.beside);
    set.colour(address.colour);
  };
  useEffect(() => {
    take(window.location.search);
    left.current = window.location.search;
    setRead(true);
    // The setters are the page's state setters: stable, and this is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!read) return;
    set.groups((ids) => keep(ids, known.groups));
    set.teachers((ids) => keep(ids, known.teachers));
    set.rooms((ids) => keep(ids, known.rooms));
    set.beside((id) => (id !== null && known.lessons && !known.lessons.has(id) ? null : id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, known.groups, known.teachers, known.rooms, known.lessons]);

  const { view, per, groups, teachers, rooms, beside, colour } = shown;
  useEffect(() => {
    if (!read) return;
    const next = addressSearch(window.location.search, { view, per, groups, teachers, rooms, beside, colour });
    // What the page leaves is its own before the address changes: the router tells the watcher of this very write (below), and the watcher must find it the page's.
    left.current = next;
    // NO STATE OF ITS OWN (g653b F1). Next 16 wraps replaceState (app-router.js): a call whose state carries `__NA` or `_N`, which is what `history.state` is on a page the router drew, is passed to the browser as
    // it is and the router is not told, so `useSearchParams` stays on the search of its last navigation (the page's own writes never reached it, and the menu's row for this page, a navigation to a
    // search the router already had, changed nothing there and was not heard). A call with no state of that kind is the router's to take in: it copies its own state into the entry and moves
    // `useSearchParams`, so that the watcher hears every address the page does not write too. Next keeps the tree it needs to go back to in the entry it copies, as it does for any URL change.
    if (next !== window.location.search) window.history.replaceState(null, "", `${window.location.pathname}${next}${window.location.hash}`);
  }, [read, view, per, groups, teachers, rooms, beside, colour]);

  const follow = useCallback(() => {
    if (left.current === null || window.location.search === left.current) return;
    // An address that says what the page shows (another parameter was written beside ours, the planning year's) is no news.
    if (addressSearch(window.location.search, latest.current.shown) === window.location.search) {
      left.current = window.location.search;
      return;
    }
    left.current = window.location.search;
    take(window.location.search);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return { follow };
}
