"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import type { MasterLesson } from "@/lib/types";
import { paletteColour, type ColourBy } from "@/lib/card-palette";

/*
 * THE COLOUR KEY (E8 PR 3): which colour is whose, in words, when the cards are coloured by teacher or by room. A colour alone says nothing to a reader who cannot tell the colours apart or does not
 * see them, and the key is the text that says it: each name beside its colour, for the lessons that are on screen (the school's other teachers are not on it). The card says its teacher and its room
 * in words as well, and teachers (and rooms) share colours, as ten colours are fewer than a class has teachers: the key lists each name beside its colour, and two names with one colour stand with the same swatch.
 *
 * ONE lazy module (a mode that is not the subject's is the exception, and the page's first load has no room for it): fetched the first time such a mode is chosen, or opened from an address.
 */
const MOST_SHOWN = 40;

export interface ColourKeyProps {
  by: Exclude<ColourBy, "subject">;
  /** The lessons on screen. */
  lessons: readonly Pick<MasterLesson, "teacherId" | "roomId">[];
  names: { teacher: (id: string) => string | undefined; room: (id: string) => string | undefined };
}

export function ColourKey({ by, lessons, names }: ColourKeyProps) {
  const t = useTranslations("timetable");
  const entries = useMemo(() => {
    const ids = new Set<string | null>();
    for (const lesson of lessons) ids.add((by === "teacher" ? lesson.teacherId : lesson.roomId) ?? null);
    const nameOf = (id: string | null) => (id === null ? t(by === "teacher" ? "noTeacher" : "noRoom") : (names[by](id) ?? ""));
    return [...ids]
      .map((id) => ({ id, name: nameOf(id), colour: paletteColour(id) }))
      .filter((entry) => entry.name !== "")
      .sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : a.name.localeCompare(b.name)));
  }, [by, lessons, names, t]);
  if (entries.length === 0) return null;
  const shown = entries.slice(0, MOST_SHOWN);

  return (
    <section aria-label={t(by === "teacher" ? "colourKeyTeacher" : "colourKeyRoom")} className="text-sm">
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {shown.map((entry) => (
          <li key={entry.id ?? "none"} className="flex items-center gap-1.5">
            <span aria-hidden="true" data-colour-swatch={entry.colour} className="inline-block h-3 w-3 shrink-0 rounded-sm" style={{ backgroundColor: entry.colour }} />
            {entry.name}
          </li>
        ))}
        {entries.length > shown.length ? <li className="text-muted-foreground">{t("colourKeyMore", { count: entries.length - shown.length })}</li> : null}
      </ul>
    </section>
  );
}
