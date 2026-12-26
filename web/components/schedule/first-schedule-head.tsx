"use client";

import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { boardMark, FIRST_SCHEDULE_BUTTON, firstScheduleKey, isActive, rememberClosed, showsByItself, wasClosed } from "@/lib/first-schedule";
import { useFirstSchedule } from "@/lib/use-first-schedule";

/*
 * LÄGG ETT FÖRSTA SCHEMA, THE BUTTON IN THE BOARD'S TOOLBAR (F1c), beside the tray's head and the fill's. It is drawn as the page mounts, for the year that is shown, and it is
 * the one that follows a run whether or not the panel is open: it opens the panel for a run that is going (or has just ended and was not closed here), says in its own label
 * how far a going run has come, and has the board read again when the run has written, so that it follows without a reload and without losing the reader's place (react-query
 * keeps the week on screen until the new one is in). The board is read at most every ten seconds while the run goes: *Gör plats* writes a brick at a time, and every tab of a
 * school shares one address's limit on those reads. When the run has ended it is read at once.
 */

/** What a run's writes change on the board and beside it. */
const BOARD_READS = ["boardTray", "masterLessons", "calendarLessons", "teacherLessons", "scheduleVersions"];

/** The least time between two reads of the board while a run goes. */
export const BOARD_EVERY_MS = 10_000;

export function FirstScheduleHead({
  yearId,
  revision,
  writable,
  open,
  onOpen,
  onToggle,
  onBoardChanged,
}: {
  yearId: string;
  /** When the board's lessons were last read: an ended run's *Ångra allt* is asked about again when they have been. */
  revision: number;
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
  const readAt = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout> | null>(null);
  const forget = () => {
    if (later.current !== null) clearTimeout(later.current);
    later.current = null;
  };
  const readBoard = () => {
    forget();
    readAt.current = Date.now();
    for (const key of BOARD_READS) void queryClient.invalidateQueries({ queryKey: [key] });
  };
  useEffect(() => {
    if (run === undefined) return;
    const mark = boardMark(run);
    const before = seen.current;
    seen.current = { year: yearId, mark };
    // The first read of a year: a run already going may have written since the board was read.
    const changed = before === null || before.year !== yearId ? run !== null && isActive(run) : before.mark !== mark;
    if (!changed) return;
    onBoardChanged();
    const wait = readAt.current + BOARD_EVERY_MS - Date.now();
    // An end is read at once; a going run's writes are gathered, and the last of them is read when its turn comes.
    if (run === null || !isActive(run) || wait <= 0) readBoard();
    else if (later.current === null) later.current = setTimeout(readBoard, wait);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, yearId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => forget, [yearId]);

  // The board was read again, after an edit of the reader's own among other things: whether an ended run can still be undone is the gateway's to say anew.
  const board = useRef(revision);
  useEffect(() => {
    if (board.current === revision) return;
    board.current = revision;
    if (run && !isActive(run) && run.canUndo) void queryClient.invalidateQueries({ queryKey: firstScheduleKey(yearId) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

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
      id={FIRST_SCHEDULE_BUTTON}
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
