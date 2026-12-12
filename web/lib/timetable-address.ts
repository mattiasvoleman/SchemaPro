/*
 * WHAT THE GRUNDSCHEMA PAGE SHOWS, AS AN ADDRESS (E8 PR 3). A copied address opens the same views: the view and what it is per, the classes, teachers and rooms the page is filtered to, the lesson the
 * view beside the board follows, and what the cards are coloured by. A value that is the page's own default is left out (so that an address with none says "as you open it", and the default rule
 * for the opening view, defaultView, still applies: an address that names no view names none), and every other parameter of the address (?year=, ?start=) is left as it is.
 *
 * Read tolerantly: an address is typed, pasted and kept for months, so a value this version does not know (a view that was renamed, an id that has been deleted, text) is taken as not there and never
 * as an error. Which ids are still the school's is for the page to ask once it has read its lists (use-timetable-address.ts); this module knows only the shape.
 */
export const VIEWS = ["board", "resources", "overview", "list"] as const;
export const PERS = ["group", "teacher", "room"] as const;
export const COLOURS = ["subject", "teacher", "room"] as const;
export type AddressView = (typeof VIEWS)[number];
export type AddressPer = (typeof PERS)[number];
export type AddressColour = (typeof COLOURS)[number];

export interface TimetableAddress {
  /** What the reader chose; null: nothing chosen, and the opening view is the page's rule. */
  view: AddressView | null;
  per: AddressPer;
  groups: string[];
  teachers: string[];
  rooms: string[];
  /** The lesson the view beside the board follows. */
  beside: string | null;
  colour: AddressColour;
}

export const NO_ADDRESS: TimetableAddress = { view: null, per: "group", groups: [], teachers: [], rooms: [], beside: null, colour: "subject" };

/** An id as the gateway writes them (a UUID) and no more than that: nothing else is carried into the page from an address. */
const ID = /^[0-9a-zA-Z-]{1,64}$/;
/** More than a school has of anything; a longer list in an address is somebody's pasting and is cut. */
const MOST_IDS = 300;

const oneOf = <T extends string>(allowed: readonly T[], value: string | null): T | null => (allowed as readonly string[]).includes(value ?? "") ? (value as T) : null;
const idsOf = (value: string | null): string[] => [...new Set((value ?? "").split(",").filter((id) => ID.test(id)))].slice(0, MOST_IDS);

export function readAddress(search: string): TimetableAddress {
  const params = new URLSearchParams(search);
  const beside = params.get("beside");
  return {
    view: oneOf(VIEWS, params.get("view")),
    per: oneOf(PERS, params.get("per")) ?? NO_ADDRESS.per,
    groups: idsOf(params.get("group")),
    teachers: idsOf(params.get("teacher")),
    rooms: idsOf(params.get("room")),
    beside: beside !== null && ID.test(beside) ? beside : null,
    colour: oneOf(COLOURS, params.get("color")) ?? NO_ADDRESS.colour,
  };
}

/** The address's search part (with its `?`, or "" for none) for `address`, on top of `current`: the parameters that are not this page's are kept, in the order they stood. */
export function addressSearch(current: string, address: TimetableAddress): string {
  const params = new URLSearchParams(current);
  const put = (key: string, value: string | null) => (value === null ? params.delete(key) : params.set(key, value));
  put("view", address.view);
  put("per", address.per === NO_ADDRESS.per ? null : address.per);
  // Written as it is read: no more of a list than `readAddress` keeps, so that an address the page writes is the address it reads back (g653 F9).
  const list = (ids: readonly string[]) => (ids.length > 0 ? ids.slice(0, MOST_IDS).join(",") : null);
  put("group", list(address.groups));
  put("teacher", list(address.teachers));
  put("room", list(address.rooms));
  put("beside", address.beside);
  put("color", address.colour === NO_ADDRESS.colour ? null : address.colour);
  // A comma is safe in a query and reads better than %2C in a link that is copied.
  const text = params.toString().replace(/%2C/g, ",");
  return text === "" ? "" : `?${text}`;
}
