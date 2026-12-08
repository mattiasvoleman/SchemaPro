import { subjectColor } from "@/lib/utils";

/*
 * WHAT A CARD IS COLOURED BY (E8 PR 3): the subject (as it always was: the colour the school gave it, else one from lib/utils.ts), or the teacher, or the room.
 *
 * A card is a tint of its colour over the page's card (`${colour}1a`, ten per cent) with the colour as the border of its left side, so the colour has to be seen against a white card in the
 * light scheme and a near-black one in the dark (`--card`, app/globals.css): a graphical object that is understood by its colour needs three to one (WCAG 1.4.11) against both. That is a band of
 * luminance, 0,12 to 0,30, and the ten below are taken from it, one for each hue that can be told from the others by a reader who sees colours; lib/card-palette.test.ts reads the numbers off the palette and the stylesheet
 * and fails for a colour that leaves the band or comes too near another. A teacher or a room is given a colour from its id, so that it is the same colour whichever teachers are shown. Ten is fewer than the teachers of a class: with five on screen it is more likely than not that two of
 * them share a colour, and with eight it is all but certain (a simulation of 5 000 random sets of ids), and a reader who does not tell red from green or blue from violet loses more pairs (the palette's pairs, as a
 * protan, deutan or tritan eye sees them, are as near as 0,3 to 2 ΔE in OKLab, times a hundred, where lib/card-palette.test.ts holds them to ten for the eye that sees colours). So the colour is a hint and never the answer:
 * the card says who it is in words, and the colour key (components/schedule/colour-key.tsx) lists the names beside their colours.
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
