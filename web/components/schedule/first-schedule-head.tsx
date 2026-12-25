"use client";

import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { boardMark, isActive, rememberClosed, showsByItself, wasClosed } from "@/lib/first-schedule";
import { useFirstSchedule } from "@/lib/use-first-schedule";

/*
 * LÄGG ETT FÖRSTA SCHEMA, THE BUTTON IN THE BOARD'S TOOLBAR (F1c), beside the tray's head and the fill's. It is drawn as the page mounts, for the year that is shown, and it is
 * the one that follows a run whether or not the panel is open: it opens the panel for a run that is going (or has just ended and was not closed here), says in its own label
 * how far a going run has come, and has the board read again when the run has written, so that it follows without a reload and without losing the reader's place (react-query
 * keeps the week on screen until the new one is in).
 */

/** What a run's writes change on the board and beside it. */
const BOARD_READS = ["boardTray", "masterLessons", "calendarLessons", "teacherLessons", "scheduleVersions"];

export function FirstScheduleHead({
  yearId,
  writable,
  open,
  onOpen,
  onToggle,
  onBoardChanged,
}: {
  yearId: string;
  /** False for a reader: the button is there only when there is a run to look at. */
  writable: boolean;
  open: boolean;
  /** The panel is to be shown: a run is going, or has just ended. */
  onOpen: () => void;
  onToggle: () => void;
  /** The run wrote lessons under the page: the page's undo steps are of another week. */
  onBoardChanged: () => void;
}) {
  const t = useTranslations("firstSchedule");
  const queryClient = useQueryClient();
  const { data: run } = useFirstSchedule(yearId);

  const seen = useRef<{ year: string; mark: string } | null>(null);
  useEffect(() => {
    if (run === undefined) return;
    const mark = boardMark(run);
    const before = seen.current;
    seen.current = { year: yearId, mark };
    // The first read of a year: a run already going may have written since the board was read.
    const changed = before === null || before.year !== yearId ? run !== null && isActive(run) : before.mark !== mark;
    if (!changed) return;
    for (const key of BOARD_READS) void queryClient.invalidateQueries({ queryKey: [key] });
    onBoardChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, yearId]);

  // Once for each attempt: a reader who closes the panel is not given it again, here or after a reload.
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!run) return;
    const attempt = `${run.id}:${run.attempt}`;
    if (shown.current === attempt || !showsByItself(run, Date.now()) || wasClosed(run)) return;
    shown.current = attempt;
    onOpen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run]);

  const going = run != null && isActive(run);
  if (!writable && !run) return null;
  return (
    <Button
      size="sm"
      variant={open ? "default" : "outline"}
      aria-expanded={open}
      aria-controls="first-schedule"
      onClick={() => {
        if (open && run) rememberClosed(run);
        onToggle();
      }}
    >
      <Wand2 />
      {going && run.total > 0 ? t("buttonRunning", { laid: run.laid, total: run.total }) : t("button")}
    </Button>
  );
}
