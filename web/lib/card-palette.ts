import { subjectColor } from "@/lib/utils";

/*
 * WHAT A CARD IS COLOURED BY (E8 PR 3): the subject (as it always was: the colour the school gave it, else one from lib/utils.ts), or the teacher, or the room.
 *
 * A card is a tint of its colour over the page's card (`${colour}1a`, ten per cent) with the colour as the border of its left side, so the colour has to be seen against a white card in the
 * light scheme and a near-black one in the dark (`--card`, app/globals.css): a graphical object that is understood by its colour needs three to one (WCAG 1.4.11) against both. That is a band of
 * luminance, 0,12 to 0,30, and the twelve below are taken from it, one for each hue that can be told from the others; lib/card-palette.test.ts reads the numbers off the palette and the stylesheet
 * and fails for a colour that leaves the band or comes too near another. A teacher or a room is given a colour from its id, so that it is the same colour whichever teachers are shown, and two
 * of more than twelve share one: the card says who it is in words, and the colour key (components/schedule/colour-key.tsx) says which colour is whose.
 */
export const CARD_PALETTE = [
  "#2563eb", // blue
  "#4d7c0f", // olive green
  "#ea580c", // orange
  "#0d9488", // teal
  "#c026d3", // magenta
  "#0284c7", // sky blue
  "#e11d48", // red
  "#a16207", // ochre
  "#8b5cf6", // violet
  "#ec4899", // pink
] as const;

/** A lesson with no teacher, or no room, in the mode that colours by it: no colour of its own. */
export const NEUTRAL_COLOUR = "#64748b";

export type ColourBy = "subject" | "teacher" | "room";

/** The colour the palette gives a key (a teacher's or a room's id): the same one every time. */
export function paletteColour(key: string | null | undefined): string {
  if (!key) return NEUTRAL_COLOUR;
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) hash = (hash * 31 + key.charCodeAt(index)) >>> 0;
  return CARD_PALETTE[hash % CARD_PALETTE.length] as string;
}

/** The colour of a lesson's card in a mode: `configured` is the subject's own colour, when the school has given it one. */
export function cardColour(by: ColourBy, lesson: { subjectId: string; teacherId?: string | null; roomId?: string | null }, configured?: string | null): string {
  if (by === "teacher") return paletteColour(lesson.teacherId);
  if (by === "room") return paletteColour(lesson.roomId);
  return subjectColor(lesson.subjectId, configured);
}
