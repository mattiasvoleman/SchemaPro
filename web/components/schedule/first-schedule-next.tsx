"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import type { LeftReason, LeftRow } from "@/lib/first-schedule";

/*
 * WHAT COMES NEXT for a row of Det som inte lades (G1): one door for each reason, or a sentence where the way is a button the panel already has, or none.
 * The advice is the handbook's table (3.9). Nothing is written from here: a brick's own form lays it, and a new run is started with Starta.
 */

type Door = "brick" | "prepare" | "run" | "rooms" | "locks" | "staffing" | "block";

/** Every reason the panel has a sentence for, and OTHER: the Record holds a reason the run gains to having its way on said. */
export const NEXT_OF: Readonly<Record<LeftReason, readonly Door[]>> = {
  NO_FREE_START: ["brick"],
  NO_ROOM: ["brick", "rooms"],
  JUDGE: ["brick"],
  REFUSED: ["brick"],
  LOCK_NO_ROOM: ["locks"],
  NO_TEACHER: ["staffing"],
  BLOCK: ["block"],
  STANDING_IN_THE_WAY: ["prepare"],
  LOCKED_IN_THE_WAY: ["prepare"],
  TIME: ["run"],
  NOT_TRIED: ["run"],
  BOARD_CHANGED: ["run"],
  // "Ladda om sidan" is the reason's own sentence.
  OTHER: [],
};

const PAGES = {
  rooms: { href: "/admin/rooms", nav: "rooms" },
  locks: { href: "/admin/constraints#salslasningar", nav: "constraints" },
  staffing: { href: "/admin/staffing", nav: "staffing" },
  block: { href: "/admin/placements", nav: "placementWeek" },
} as const;

/** The sentence said with a reason whose door alone does not say what to do. */
const HINTS: Partial<Record<LeftReason, "NO_FREE_START" | "NO_ROOM" | "BLOCK">> = {
  NO_FREE_START: "NO_FREE_START",
  NO_ROOM: "NO_ROOM",
  BLOCK: "BLOCK",
};

const LINK = "inline-flex min-h-11 items-center font-medium underline underline-offset-4 sm:min-h-8";
const BUTTON = "h-auto min-h-11 max-w-full whitespace-normal p-0 text-left sm:min-h-8";

export function LeftNext({
  row,
  writable,
  busy,
  canContinue,
  onOpenBrick,
  onPrepare,
}: {
  row: LeftRow;
  writable: boolean;
  busy: boolean;
  /** The run can be continued: Fortsätt is the button below; else Ny körning. */
  canContinue: boolean;
  onOpenBrick: (row: LeftRow) => void;
  onPrepare: () => void;
}) {
  const t = useTranslations("firstSchedule.next");
  const tNav = useTranslations("nav");
  // A block's card has no brick of its own: where a brick would be opened, the block is the way (the reason's sentence stands).
  const ofBlock = row.card === true && NEXT_OF[row.reason].includes("brick");
  const doors: readonly Door[] = ofBlock ? ["block"] : NEXT_OF[row.reason];
  const hint = ofBlock ? "BLOCK" : HINTS[row.reason];
  const named = { group: row.group, subject: row.subject };
  if (doors.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3" data-testid="first-schedule-next">
      {hint && writable ? <span className="basis-full text-xs text-muted-foreground">{t(`hint.${hint}`)}</span> : null}
      {doors.map((door) => {
        if (door === "brick") {
          return writable ? (
            <Button key={door} type="button" variant="link" size="sm" className={BUTTON} disabled={busy} aria-label={t("openBrickFor", named)} data-writes="SCHEMALAGGNING" onClick={() => onOpenBrick(row)}>
              {t("openBrick")}
            </Button>
          ) : null;
        }
        if (door === "prepare") {
          return writable ? (
            <Button key={door} type="button" variant="link" size="sm" className={BUTTON} disabled={busy} data-writes="SCHEMALAGGNING" onClick={onPrepare}>
              {t("prepare")}
            </Button>
          ) : null;
        }
        if (door === "run") {
          return writable ? (
            <span key={door} className="text-xs text-muted-foreground">
              {t(canContinue ? "pressContinue" : "pressNew")}
            </span>
          ) : null;
        }
        const page = PAGES[door];
        return (
          <Link key={door} href={page.href} className={LINK}>
            {tNav(page.nav)}
          </Link>
        );
      })}
    </div>
  );
}
