"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { apiErrorText } from "@/lib/api-error-text";
import { placementWarningLink } from "@/components/schedule/placement-warning-link";
import { savedToast } from "@/lib/staffing-warnings";
import { fetchTray, layBodyOf, layBrick, layFailureOf, type TrayBrick } from "@/lib/board-tray";
import { askWhatFits, candidatesKey, candidatesOf, readWhatFits, type FitAnswer, type WhatFits } from "@/lib/what-fits";
import { Button } from "@/components/ui/button";

/*
 * VAD KAN LIGGA HÄR? IN THE BOARD'S OWN DIALOG FOR A CLICK ON EMPTY TIME (E19).
 *
 * The schemaläggare clicked an empty day and clock; this asks which of the bricks of Att lägga can stand there (POST /master-lessons/what-fits-here),
 * best first, the ones that would have a free room before the ones that would have none, and offers to lay one. A click on a brick lays it as the
 * tray's own form does (POST /board-tray/lay, judged as a hand edit is, in the room the answer says), so that nothing here decides what may stand.
 * What does not fit is said with why, in a list of its own that is closed until it is opened.
 *
 * Closed until opened, and asked only then: the question reads the whole year, so it is not asked of every click on an empty time. It is asked again
 * after a moment when the day or the clock changes while it is open, and when the tray changes.
 */

const TRAY_KEY = "boardTray";
const DELAY_MS = 300;
/** How many of the bricks that fit are listed before "show more". */
const FITS_SHOWN = 6;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The value as it stood `ms` ago, so that a field being typed in is not a question for each key. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

export interface WhatFitsHereProps {
  yearId: string;
  /** When the page last read the lessons of the grundschema: the tray is read again after it. */
  revision: number;
  /** The day (1–5) and the clock the dialog's fields say. */
  dayOfWeek: number;
  startTime: string;
  subjectName: (subjectId: string) => string;
  groupName: (groupId: string) => string;
  roomName: (roomId: string) => string | null;
  /** Wraps a write in the question the page asks before a change that reaches the published calendar (Direkt), as the tray's lay is. */
  guard?: <T>(send: () => Promise<T>) => Promise<T>;
  /** A brick was laid: the dialog closes and the page reads the lessons again. */
  onLaid: () => void;
}

export function WhatFitsHere(props: WhatFitsHereProps) {
  const t = useTranslations("whatFits");
  const tDays = useTranslations("days");
  const [opened, setOpened] = useState(false);
  return (
    <section className="col-span-2 space-y-2 rounded-md border p-3" aria-labelledby="what-fits-title" data-what-fits-here="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p id="what-fits-title" className="text-sm font-medium">
            {t("title")}
          </p>
          <p className="text-xs text-muted-foreground">{t("hint", { day: tDays(String(props.dayOfWeek)), time: props.startTime })}</p>
        </div>
        <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-8" aria-expanded={opened} onClick={() => setOpened((open) => !open)}>
          {opened ? t("hide") : t("show")}
        </Button>
      </div>
      {/* The question is read only when the door is opened: the queries live in the body, which is not mounted before. */}
      {opened ? <WhatFitsBody {...props} /> : null}
    </section>
  );
}

function WhatFitsBody({ yearId, revision, dayOfWeek, startTime, subjectName, groupName, roomName, guard, onLaid }: WhatFitsHereProps) {
  const t = useTranslations("whatFits");
  const tTray = useTranslations("boardTray");
  const tPossible = useTranslations("boardPossible");
  const tDays = useTranslations("days");
  const tCommon = useTranslations("common");
  const tEngine = useTranslations("engineMessages");
  const tSwaps = useTranslations("swaps");
  const queryClient = useQueryClient();
  const [showAll, setShowAll] = useState(false);
  const [laying, setLaying] = useState<number | null>(null);

  const tray = useQuery({ queryKey: [TRAY_KEY, yearId, revision], queryFn: () => fetchTray(yearId), staleTime: 30_000 });
  const bricks = candidatesOf(tray.data);
  const settledTime = useSettled(startTime, DELAY_MS);
  const settledDay = useSettled(dayOfWeek, DELAY_MS);
  const clockOk = CLOCK.test(settledTime);
  const asked = candidatesKey(bricks);
  // What is shown is for the time that was asked, and not for the fields as they stand a moment later; and nothing is asked of a time the fields have left.
  const typing = startTime !== settledTime || dayOfWeek !== settledDay;
  const fits = useQuery({
    queryKey: ["whatFits", yearId, revision, settledDay, settledTime, asked],
    queryFn: ({ signal }) => askWhatFits(yearId, settledDay, settledTime, bricks, signal),
    staleTime: 30_000,
    retry: false,
    enabled: clockOk && bricks.length > 0 && !typing,
  });
  const answer: WhatFits | null = typing ? null : readWhatFits(fits.data);

  const lay = async (index: number) => {
    const brick = bricks[index];
    const entry = answer?.answers[index];
    if (!brick || !entry || laying !== null) return;
    setLaying(index);
    const room = entry.lessons?.[0]?.roomId ?? null;
    try {
      const body = layBodyOf(brick, yearId, { dayOfWeek: settledDay, startTime: settledTime, roomId: room });
      const result = await (guard ? guard(() => layBrick(body)) : layBrick(body));
      const where = {
        lesson: tTray("brick", { subject: subjectName(brick.subjectId), className: groupName(brick.studentGroupId) }),
        day: tDays(String(settledDay)),
        from: settledTime,
        to: result.lesson.endTime ?? "",
      };
      savedToast(tEngine, result.noRoom ? tTray("laidNoRoom", where) : tTray("laid", where), result.lesson.warnings, undefined, undefined, (count) => tCommon("andMore", { count }), placementWarningLink(result.lesson.warnings, tSwaps("showPlacement")));
      for (const key of [TRAY_KEY, "masterLessons", "calendarLessons", "teacherLessons", "whatFits"]) void queryClient.invalidateQueries({ queryKey: [key] });
      onLaid();
    } catch (error) {
      const found = layFailureOf(error);
      if (found.kind === "STALE") {
        toast.error(tTray("errors.stale"));
        void queryClient.invalidateQueries({ queryKey: [TRAY_KEY] });
      } else {
        toast.error(apiErrorText(error, tCommon));
      }
    } finally {
      setLaying(null);
    }
  };

  const fitting = answer ? answer.fits.flatMap((index) => (answer.answers[index] ? [answer.answers[index]!] : [])) : [];
  const fitSet = new Set(fitting.map((entry) => entry.index));
  const others = answer ? answer.answers.filter((entry) => !fitSet.has(entry.index)) : [];
  const listed = showAll ? fitting : fitting.slice(0, FITS_SHOWN);

  const nameOf = (entry: FitAnswer): string => {
    const brick: TrayBrick | undefined = bricks[entry.index];
    return brick ? tTray("brick", { subject: subjectName(brick.subjectId), className: groupName(brick.studentGroupId) }) : `${entry.subjectName} ${entry.className}`;
  };
  /** The room, in words: the room the answer gives (by name when the page has the school's rooms), none that is free, or a shared room that may be chosen; nothing for a school that has no rooms to say. */
  const roomText = (entry: FitAnswer): string => {
    const roomId = entry.lessons?.[0]?.roomId ?? null;
    if (roomId !== null) {
      const named = roomName(roomId);
      return named ? t("inRoom", { room: named }) : t("inRoomUnnamed");
    }
    if (entry.roomless) return t("noFreeRoom");
    if (entry.sharedRoom) return t("sharedRoomLater");
    return "";
  };
  const whyNot = (entry: FitAnswer): string => {
    switch (entry.answer) {
      case "CLOSED":
        return entry.code ? t("closedBy", { rule: tPossible(`closed.${entry.code}`) }) : t("closed");
      case "IN_THE_WAY": {
        const blocker = entry.blockerId ? answer?.blockers[entry.blockerId] : undefined;
        return blocker ? tPossible("inTheWay", { subject: blocker.subjectName, className: blocker.className }) : tPossible("inTheWayUnnamed");
      }
      case "CROWDED":
        // `units` 0 is a time the prune let through and the check refused (a rule only it holds): no lesson is said to have to move.
        return entry.locked ? t("crowdedLocked") : (entry.units ?? 1) > 0 ? t("crowded") : t("refused");
      case "PLACED":
        return t("placed");
      case "STANDS":
        return t("stands");
      default:
        return t("unjudged");
    }
  };

  return (
        <div className="space-y-2 text-sm" aria-live="polite">
          {!clockOk ? <p className="text-muted-foreground">{t("noClock")}</p> : null}
          {clockOk && tray.isLoading ? <p className="text-muted-foreground">{t("loading")}</p> : null}
          {clockOk && !tray.isLoading && (tray.isError || tray.data === null) ? <p className="text-muted-foreground">{t("trayFailed")}</p> : null}
          {clockOk && tray.data && bricks.length === 0 ? <p className="text-muted-foreground">{t("noBricks")}</p> : null}
          {clockOk && bricks.length > 0 && (fits.isLoading || typing) ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              {t("asking")}
            </p>
          ) : null}
          {clockOk && !typing && fits.isError ? <p className="text-muted-foreground">{t("failed")}</p> : null}
          {answer ? (
            <>
              {fitting.length === 0 ? <p className="text-muted-foreground">{t("none")}</p> : null}
              {fitting.length > 0 ? (
                <ol className="space-y-1" aria-label={t("fitsLabel", { count: fitting.length })}>
                  {listed.map((entry) => (
                    <li key={entry.index} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-2 py-1" data-fit-rank={entry.rank ?? undefined}>
                      <span className="min-w-0">
                        <span className="font-medium">{nameOf(entry)}</span>
                        <span className="ml-2 text-xs text-muted-foreground">{t("minutes", { minutes: entry.minutes })}</span>
                        {roomText(entry) !== "" ? (
                          <span
                            className={entry.roomless ? "ml-2 text-xs text-warning-foreground" : "ml-2 text-xs text-muted-foreground"}
                            data-fit-room={entry.roomless ? "none" : entry.sharedRoom ? "shared" : "ok"}
                          >
                            {roomText(entry)}
                          </span>
                        ) : null}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        className="min-h-11 sm:min-h-8"
                        disabled={laying !== null}
                        aria-label={t("layLabel", { lesson: nameOf(entry), day: tDays(String(dayOfWeek)), time: startTime })}
                        onClick={() => void lay(entry.index)}
                        data-writes="SCHEMALAGGNING"
                      >
                        {laying === entry.index ? <Loader2 className="animate-spin" /> : null}
                        {t("lay")}
                      </Button>
                    </li>
                  ))}
                </ol>
              ) : null}
              {fitting.length > FITS_SHOWN ? (
                <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-8" onClick={() => setShowAll((all) => !all)}>
                  {showAll ? t("showFewer") : t("showMore", { count: fitting.length - FITS_SHOWN })}
                </Button>
              ) : null}
              {answer.stats.truncated ? <p className="text-xs text-muted-foreground">{t("truncated")}</p> : null}
              {others.length > 0 ? (
                <details>
                  <summary className="cursor-pointer text-muted-foreground">{t("others", { count: others.length })}</summary>
                  <ul className="mt-1 max-h-48 list-none space-y-0.5 overflow-y-auto pl-1 text-xs text-muted-foreground">
                    {others.map((entry) => (
                      <li key={entry.index}>
                        {nameOf(entry)}: {whyNot(entry)}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          ) : null}
        </div>
  );
}
