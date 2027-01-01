"use client";

import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Notice } from "@/components/ui/notice";
import { Link } from "@/i18n/navigation";
import { fetchTray } from "@/lib/board-tray";
import { CHECK_OF_GAP, SCHOOL_WIDE_CHECKS, trayCheck, type CheckWeight } from "@/lib/first-schedule-checks";
import type { IntakeGap } from "@/lib/intake";
import { useIntake } from "@/lib/intake-queries";

/*
 * BEFORE THE RUN (G1): what stops a first schedule or makes it worse, said above Starta. The counts are Vad kom in's and the tray's; nothing here judges.
 * Both are read again each time the window is looked at: a gap is often mended in another tab. Starta is never shut by this: the gateway says its own no.
 */

interface Line {
  id: string;
  weight: CheckWeight;
  text: string;
  /** The page that mends it, named as the menu names it (messages `nav`). */
  href: string;
  nav: string;
}

/** Where each of Vad kom in's gaps that speaks of the run is mended. */
const PAGE_OF: Readonly<Record<string, { href: string; nav: string }>> = {
  NO_REQUIREMENTS: { href: "/admin/requirements", nav: "requirements" },
  NO_ROOMS: { href: "/admin/rooms", nav: "rooms" },
  ROOM_TYPE_WITHOUT_ROOM: { href: "/admin/rooms", nav: "rooms" },
  FRAME_TIMES_MISSING: { href: "/admin/frame-times", nav: "frameTimes" },
  LUNCH_OFF: { href: "/admin/constraints#skolregler", nav: "constraints" },
  CLASSES_WITHOUT_POSTS: { href: "/admin/requirements", nav: "requirements" },
  CLASSES_WITHOUT_GRADE: { href: "/admin/groups", nav: "groups" },
  TEACHING_GROUPS_WITHOUT_MEMBERS: { href: "/admin/groups", nav: "groups" },
};

export function FirstScheduleBefore({ yearId, writable }: { yearId: string; writable: boolean }) {
  const t = useTranslations("firstSchedule.before");
  const tNav = useTranslations("nav");
  const intake = useIntake();
  // The year's own lessons, as a run would lay them: the intake reads the active year alone, the tray any year.
  const tray = useQuery({
    queryKey: ["boardTray", yearId, "before"],
    queryFn: () => fetchTray(yearId),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });

  // One read that has answered says what it knows while the other is on its way.
  const reading = intake.isPending || tray.isPending;
  const view = intake.data && Array.isArray(intake.data.areas) ? intake.data : null;
  const ofTheYear = view !== null && view.year?.id === yearId;
  const gaps: IntakeGap[] = view?.areas.flatMap((area) => area.gaps) ?? [];
  const lines: Line[] = [];
  for (const gap of gaps) {
    const weight = CHECK_OF_GAP[gap.code];
    const page = PAGE_OF[gap.code];
    if (!weight || !page || gap.count === 0 || (!ofTheYear && !SCHOOL_WIDE_CHECKS.has(gap.code))) continue;
    // A school with no ramtid at all is laid in a standard day; one with some leaves the years without one bound by none.
    const noFrames = gap.code === "FRAME_TIMES_MISSING" && view!.areas.find((area) => area.area === "FRAME_TIMES")?.found.frameTimes === 0;
    const key = noFrames ? "NO_FRAME_TIMES" : gap.code;
    lines.push({ id: gap.code, weight, text: t(`gaps.${key}`, { count: gap.count }), ...page });
  }
  if (tray.data) {
    const check = trayCheck(tray.data.bricks);
    // Vad kom in reads the active year alone; the tray says of any year that it has no lesson to lay.
    if (tray.data.tally.lessons === 0 && !lines.some((line) => line.id === "NO_REQUIREMENTS")) lines.push({ id: "NO_REQUIREMENTS", weight: "stops", text: t("gaps.NO_REQUIREMENTS"), ...PAGE_OF.NO_REQUIREMENTS! });
    // Vad kom in grades the unstaffed posts HARD where the school has chosen Vägra, with none unstaffed too; the run does not ask.
    const refuses = gaps.some((gap) => gap.code === "UNSTAFFED_POSTS" && gap.level === "HARD");
    if (check.sharedWithoutTeacher > 0) lines.push({ id: "SHARED", weight: "stops", text: t("shared", { count: check.sharedWithoutTeacher }), href: "/admin/staffing", nav: "staffing" });
    if (check.blockApart > 0) lines.push({ id: "BLOCK", weight: "stops", text: t("block", { count: check.blockApart }), href: "/admin/placements", nav: "placementWeek" });
    if (check.laidWithoutTeacher > 0) {
      lines.push({
        id: "UNTAUGHT",
        weight: "lowers",
        text: [t("untaught", { count: check.laidWithoutTeacher }), refuses ? t("untaughtRefuse") : null].filter(Boolean).join(" "),
        href: "/admin/staffing",
        nav: "staffing",
      });
    }
  }

  const failed = !reading && (view === null || tray.isError || !tray.data);
  const otherYear = view !== null && !ofTheYear;
  const waiting = reading ? (
    <p className="text-xs text-muted-foreground" aria-busy="true">
      {t("reading")}
    </p>
  ) : null;
  if (lines.length === 0 && !failed && !otherYear) return waiting;
  const stops = lines.filter((line) => line.weight === "stops");
  const lowers = lines.filter((line) => line.weight === "lowers");
  const item = (line: Line): ReactNode => (
    <li key={line.id}>
      {line.text}{" "}
      <Link href={line.href} className="font-medium underline underline-offset-4">
        {tNav(line.nav)}
      </Link>
    </li>
  );

  return (
    <section aria-labelledby="first-schedule-before" className="max-w-prose space-y-2 text-sm" data-testid="first-schedule-before">
      <h3 id="first-schedule-before" className="font-medium">
        {t("title")}
      </h3>
      {stops.length > 0 ? (
        // Read where it stands, above Starta: no live region, which would speak again each time the window is looked at.
        <Notice tone="warning" role={null}>
          <ul className="space-y-1">{stops.map(item)}</ul>
        </Notice>
      ) : null}
      {lowers.length > 0 ? (
        <details>
          <summary className="min-h-11 cursor-pointer content-center sm:min-h-6">{t("lowersSummary", { count: lowers.length })}</summary>
          <ul className="list-disc space-y-1 pl-5 pt-1">{lowers.map(item)}</ul>
        </details>
      ) : null}
      {otherYear ? <p className="text-xs text-muted-foreground">{t("otherYear")}</p> : null}
      {waiting}
      {failed ? <p className="text-xs text-muted-foreground">{writable ? `${t("failed")} ${t("failedStart")}` : t("failed")}</p> : null}
      <p className="text-xs text-muted-foreground">
        <Link href="/admin/intake" className="underline underline-offset-2">
          {t("intake")}
        </Link>
      </p>
    </section>
  );
}
