import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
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
 * THE ADDRESS AND THE PAGE (E8 PR 3). What the page shows is read from the address once, after mount (as the planning year's ?year= is: not with useSearchParams, which would opt the route out of
 * static rendering; and the page's reads wait for the year, which waits for the address, so nothing is drawn for a view the address then replaces), and written back as it changes: replaceState
 * and not a new entry in the history, since a filter is not a place to go back to, and not the router, whose navigation would draw the route again for what this page holds already.
 *
 * An id in the address that the school no longer has (a class that was removed, a lesson that was deleted, a link kept for months) is let go once the lists are in, and so goes out of the address too.
 */
export function useTimetableAddress(shown: ShownState, set: ShownSetters, known: KnownIds): void {
  const [read, setRead] = useState(false);
  useEffect(() => {
    const address = readAddress(window.location.search);
    set.view(address.view);
    set.per(address.per);
    set.groups(address.groups);
    set.teachers(address.teachers);
    set.rooms(address.rooms);
    set.beside(address.beside);
    set.colour(address.colour);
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
    if (next !== window.location.search) window.history.replaceState(window.history.state, "", `${window.location.pathname}${next}${window.location.hash}`);
  }, [read, view, per, groups, teachers, rooms, beside, colour]);
}
