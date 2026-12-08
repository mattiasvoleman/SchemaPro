import { subjectColor } from "@/lib/utils";

/*
 * WHAT A CARD IS COLOURED BY (E8 PR 3): the subject (as it always was: the colour the school gave it, else one from lib/utils.ts), or the teacher, or the room.
 *
 * A card is a tint of its colour over the page's card (`${colour}1a`, ten per cent) with the colour as the border of its left side, so the colour has to be seen against a white card in the
 * light scheme and a near-black one in the dark (`--card`, app/globals.css): a graphical object that is understood by its colour needs three to one (WCAG 1.4.11) against both. That is a band of
 * luminance, 0,12 to 0,30, and the ten below are taken from it. They were found by a search (a simulated annealing over the sRGB colours that pass the contrast, in steps of six) for the ten that stand
 * as far from each other and from the neutral as can be, as the WORST of four eyes sees them: normal sight, protan, deutan and tritan (Machado, Oliveira and Fernandes 2009, severity 1,0), the distance being
 * OKLab's, times a hundred. The first palette, chosen for normal sight alone, had pairs at 0,3 (olive and orange for a protan eye) and 1,5 (magenta and sky blue for a deutan); this one keeps every pair at
 * ten or more for normal sight and at seven or more for each of the three (lib/card-palette.test.ts reads the numbers off the palette and holds them, with the contrast read off the stylesheet). The luminance band is
 * what limits it: ten colours of one lightness are told apart by hue and saturation only, and for the eyes that lose a hue the floor of seven is near what the band allows.
 *
 * A teacher or a room is given a colour from its id, so that it is the same colour whichever teachers are shown. Ten is fewer than the teachers of a class: with five on screen it is more likely than not that
 * two of them share a colour, and with eight it is all but certain (a simulation of 5 000 random sets of ids). That is accepted: the colour is a hint and never the answer, the card says who it is in words, and
 * the colour key (components/schedule/colour-key.tsx) lists the names beside their colours.
 */
export const CARD_PALETTE = [
  "#ae840c", // ochre
  "#d26c6c", // salmon
  "#ba12c0", // magenta
  "#d22424", // red
  "#067818", // green
  "#9c605a", // clay
  "#a266fc", // violet
  "#1e96ba", // blue-green
  "#8a2afc", // purple
  "#f0069c", // pink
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
