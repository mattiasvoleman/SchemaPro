import type { LessonRecurrence } from "@/lib/types";

/*
 * THE CARDS OF THE FÖRLÄGGNINGAR NO LESSON STANDS FOR (L2e), as the board draws them (components/schedule/placed-layer.tsx). The tray's button reads them with the year's tray, which the board fetches
 * anyway, and puts them here, filtered as the board is. Kept outside React and small, as the proposals' stores are: the timetable's first load carries it (components/schedule/placed-behind.tsx).
 */
export interface PlacedCard {
  id: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  studentGroupId: string;
  teacherIds: string[];
  roomId: string | null;
  /** "Matematik 7A". */
  label: string;
  /** The teachers by name, or null when the row has none. */
  teachers: string | null;
  /** The room's name, or null where Generera chooses it. */
  room: string | null;
  recurrence: LessonRecurrence;
  /** The post runs a part of the year. */
  dated: boolean;
  moved: boolean;
  /** To the förläggning in Förlägg i veckan. */
  href: string;
}

let cards: PlacedCard[] | null = null;
let said = "null";
const listeners = new Set<() => void>();

/** The cards of one board of the views by class, teacher and room: `id` is the board's key, "__none__" for the board of no teacher or no room. */
export function placedOn(all: PlacedCard[] | null, view: "none" | "teacher" | "room" | "group", id: string): PlacedCard[] | undefined {
  if (!all) return undefined;
  const key = id === "__none__" ? null : id;
  return all.filter((card) =>
    view === "teacher" ? (key === null ? card.teacherIds.length === 0 : card.teacherIds.includes(key)) : view === "room" ? card.roomId === key : view !== "group" || card.studentGroupId === key,
  );
}

export const placedCards = {
  get: (): PlacedCard[] | null => cards,
  /** The cards to draw; an empty list is none, so that the layer is not fetched for a year with no förläggning. */
  set(next: PlacedCard[] | null): void {
    const value = next && next.length > 0 ? next : null;
    // Said once for the same cards: the page draws the tray's button again at every change of its own.
    const text = JSON.stringify(value);
    if (text === said) return;
    said = text;
    cards = value;
    for (const listener of [...listeners]) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
