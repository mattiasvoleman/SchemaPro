"use client";

import { useTranslations } from "next-intl";
import { menuLines } from "@/lib/school-menu";
import { cn } from "@/lib/utils";

/**
 * One day's menu, a dish to a line. Read as one unit, "Matsedel måndag: …"; the school's own words are marked as Swedish. `named`
 * writes "Matsedel" above the dishes too, where nothing else on the screen says what they are.
 */
export function DayMenu({ day, text, named = false, className }: { day: string; text: string; named?: boolean; className?: string }) {
  const t = useTranslations("schoolMenu");
  const lines = menuLines(text);
  return (
    <span className={cn("block text-sm", className)}>
      {named ? (
        <span aria-hidden className="block font-medium">
          {t("menu")}
        </span>
      ) : null}
      <span className="sr-only">{t("spoken", { day })} </span>
      {lines.map((line, index) => (
        <span key={index} lang="sv" className="block [overflow-wrap:anywhere]">
          {line}
          {index < lines.length - 1 ? <span className="sr-only">, </span> : null}
        </span>
      ))}
    </span>
  );
}
