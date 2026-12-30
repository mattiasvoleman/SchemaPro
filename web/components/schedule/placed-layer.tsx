"use client";

import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type { GridLanes } from "@/lib/card-lanes";
import type { PlacedCard } from "@/lib/placed-store";
import { clockOf } from "@/lib/possible-times";

/*
 * THE FÖRLÄGGNINGAR NO LESSON STANDS FOR, DRAWN ON ONE DAY OF THE BOARD (L2e).
 *
 * A card where Generera will lay the row, in the part of the column the grid gave it beside the lessons, so that neither covers the other. It is not a lesson: it cannot be dragged or chosen and has no menu, and it
 * says so to a screen reader, with the timplanspost it is of. What sets it apart is a dashed edge and the word "Förlagd", not a colour. The card itself lets the pointer through to the column (an empty
 * slot still makes a lesson); only the link takes it, to the förläggning in Förlägg i veckan.
 */
export interface PlacedLayerProps {
  day: number;
  scale: { startMinutes: number; pxPerMinute: number };
  cards: readonly PlacedCard[];
  lanes: GridLanes;
}

export default function PlacedLayer({ day, scale, cards, lanes }: PlacedLayerProps) {
  const t = useTranslations("placedLayer");
  const tDays = useTranslations("days");
  return (
    <div data-placed-layer={day} className="pointer-events-none absolute inset-0 overflow-hidden">
      {cards.map((card) => {
        const at = card.dayOfWeek === day ? lanes.get(card.id) : undefined;
        if (!at) return null;
        const when = { lesson: card.label, day: tDays(String(day)), from: clockOf(card.startMinutes), to: clockOf(card.endMinutes) };
        const from = at.clear ?? card.startMinutes;
        const weeks = [card.recurrence === "ODD_WEEKS" ? t("odd") : card.recurrence === "EVEN_WEEKS" ? t("even") : null, card.dated ? t("dated") : null].filter(Boolean).join(" · ");
        return (
          <div
            key={card.id}
            role="group"
            aria-label={t("cardName", when)}
            className="absolute overflow-hidden rounded-sm border-2 border-dashed border-muted-foreground bg-background px-1 py-0.5 text-[0.6875rem] leading-tight text-foreground"
            style={{
              top: `${(from - scale.startMinutes) * scale.pxPerMinute}px`,
              height: `${Math.max(14, (card.endMinutes - from) * scale.pxPerMinute)}px`,
              left: `calc(${at.left * 100}% + 1px)`,
              width: `calc(${at.width * 100}% - 3px)`,
            }}
          >
            <p className="truncate">
              <Link href={card.href} aria-label={t("linkName", when)} className="pointer-events-auto font-semibold underline underline-offset-1">
                {t("placed")}
              </Link>{" "}
              <span className="font-semibold">{card.label}</span>
            </p>
            {/* Second, so that a card as short as a 40-minute lesson still shows it. */}
            {card.moved ? <p className="truncate">{t("moved")}</p> : null}
            <p className="truncate text-muted-foreground">{[card.teachers, card.room ?? t("roomByGenerera"), weeks].filter(Boolean).join(" · ")}</p>
            <span className="sr-only">
              {card.moved ? `${t("movedLong")} ` : ""}
              {t("notMovable")}
            </span>
          </div>
        );
      })}
    </div>
  );
}
